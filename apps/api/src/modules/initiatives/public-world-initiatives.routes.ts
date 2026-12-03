import { Router } from "express";

import type { WorldInitiativesPublicProjection } from "@hu/types";

import { createSuccessResponse } from "../../shared/http-response.js";
import { getInitiativeSupportTotalsBatch } from "../initiative-support/initiative-support.service.js";
import { listInitiatives } from "./initiative.store.js";
import {
  listWorldInitiativeCardProjections,
  WORLD_INITIATIVES_DEFAULT_LIMIT,
} from "./initiative-world-initiatives.projection.js";

const publicWorldInitiativesRouter = Router();

export async function loadPublicWorldInitiatives(
  limit: number,
): Promise<WorldInitiativesPublicProjection> {
  const cards = listWorldInitiativeCardProjections(listInitiatives(), limit);
  const support = await getInitiativeSupportTotalsBatch(cards.map((card) => card.initiativeId));
  const initiatives = cards.map((card) => {
    if (!support.available) {
      return card;
    }
    const totals = support.totals.get(card.initiativeId) ?? { likes: 0, dislikes: 0 };
    return {
      ...card,
      supportSummary: {
        likes: totals.likes,
        dislikes: totals.dislikes,
      },
    };
  });

  return {
    scope: "world",
    scopeLabel: "World",
    source: "projection",
    generatedAt: new Date().toISOString(),
    initiatives,
  };
}

publicWorldInitiativesRouter.get("/world-initiatives", async (req, res) => {
  const parsedLimit = Number.parseInt(
    String(req.query.limit ?? WORLD_INITIATIVES_DEFAULT_LIMIT),
    10,
  );
  const limit = Number.isFinite(parsedLimit) ? parsedLimit : WORLD_INITIATIVES_DEFAULT_LIMIT;
  const payload = await loadPublicWorldInitiatives(limit);

  res.json(createSuccessResponse(payload, "World initiatives projection loaded."));
});

export default publicWorldInitiativesRouter;
