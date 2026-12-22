import { Router } from "express";

import { createSuccessResponse } from "../../shared/http-response.js";
import { ordinaryPublicNoStore } from "../../shared/ordinary-public-no-store.js";
import { getImplementation } from "./implementation.store.js";
import { toPublicImplementationProjection } from "./public-implementation.projection.js";

const publicImplementationRouter = Router();

function createFailureResponse(message: string) {
  return {
    success: false,
    data: null,
    meta: {},
    links: {},
    message,
  };
}

publicImplementationRouter.get("/:implementationId", ordinaryPublicNoStore, async (req, res) => {
  const implementationId = Array.isArray(req.params.implementationId)
    ? req.params.implementationId[0]
    : req.params.implementationId;
  const implementation = getImplementation(implementationId ?? "");

  const projection = implementation ? await toPublicImplementationProjection(implementation) : null;

  if (!projection) {
    res.status(404).json(createFailureResponse("Public Implementation not found."));
    return;
  }

  res.json(createSuccessResponse(projection, "Public implementation loaded."));
});

export default publicImplementationRouter;
