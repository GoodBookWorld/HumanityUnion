import { Router } from "express";

import { createSuccessResponse } from "../../shared/http-response.js";
import { requireJwtAuthenticationMiddleware } from "../auth/auth.middleware.js";
import { findAuthUserById } from "../auth/auth-user.repository.js";
import { isPublicVerificationFixtureRecord } from "./public-civic-archive-fixture-guard.js";
import { getArchiveRecordById } from "./public-civic-archive.store.js";

export const adminCivicArchiveRouter = Router();

function failure(message: string) {
  return { success: false, data: null, meta: {}, links: {}, message };
}

adminCivicArchiveRouter.get(
  "/verification-fixtures/:archiveRecordId",
  requireJwtAuthenticationMiddleware,
  async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const user = await findAuthUserById(req.auth!.id);
    if (!user || user.status !== "active" || user.role !== "admin") {
      res.status(403).json(failure("Administrator access is required."));
      return;
    }

    const record = getArchiveRecordById(String(req.params.archiveRecordId ?? ""));
    if (!record || !isPublicVerificationFixtureRecord(record)) {
      res.status(404).json(failure("Civic archive verification fixture not found."));
      return;
    }

    res.json(createSuccessResponse(record, "Civic archive verification fixture loaded."));
  },
);
