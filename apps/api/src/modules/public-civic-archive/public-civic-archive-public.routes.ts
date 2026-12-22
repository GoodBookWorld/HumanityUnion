import { Router } from "express";

import { createSuccessResponse } from "../../shared/http-response.js";
import { ordinaryPublicNoStore } from "../../shared/ordinary-public-no-store.js";
import { getInitiativeById } from "../initiatives/initiative.store.js";
import { getImpactById } from "../initiative-public-impact/initiative-public-impact.store.js";
import { parseCivicArchiveIndexQuery } from "./civic-archive-index-query.js";
import {
  computeCivicArchiveLifecycleMetricsForRecords,
  getCivicArchiveLifecycleRecord,
  listCivicArchiveLifecycleRecords,
  resolveCivicArchiveLifecycleRecord,
} from "./public-civic-archive-lifecycle.projection.js";
import {
  computePublicCivicArchiveMetrics,
  getLatestPublishedPublicCivicArchiveForInitiative,
  getPublishedPublicCivicArchiveForImpact,
  listPublicCivicArchiveForInitiative,
} from "./public-civic-archive.projection.js";
import { isPublicCivicArchiveRoot } from "./public-civic-archive.store.js";

function createFailureResponse(message: string) {
  return {
    success: false,
    data: null,
    meta: {},
    links: {},
    message,
  };
}

const publicCivicArchivePublicRouter = Router();

publicCivicArchivePublicRouter.get("/", ordinaryPublicNoStore, async (req, res) => {
  const indexQuery = parseCivicArchiveIndexQuery(req.query as Record<string, unknown>);
  const records = await listCivicArchiveLifecycleRecords(indexQuery);
  const metrics = computeCivicArchiveLifecycleMetricsForRecords(records);

  res.json(
    createSuccessResponse(records, "Public civic archive index loaded.", {
      metrics,
      total: records.length,
    }),
  );
});

publicCivicArchivePublicRouter.get("/:archiveRecordId", ordinaryPublicNoStore, async (req, res) => {
  const id = Array.isArray(req.params.archiveRecordId)
    ? (req.params.archiveRecordId[0] ?? "")
    : (req.params.archiveRecordId ?? "");
  const lifecycle = await resolveCivicArchiveLifecycleRecord(id);

  if (!lifecycle) {
    res.status(404).json(createFailureResponse("Public civic archive record is not available."));
    return;
  }

  res.json(createSuccessResponse(lifecycle, "Public civic archive lifecycle record loaded."));
});

export const publicCivicArchiveByInitiativeRouter = Router();

publicCivicArchiveByInitiativeRouter.get("/:initiativeId/civic-archive", ordinaryPublicNoStore, async (req, res) => {
  const initiativeId = Array.isArray(req.params.initiativeId)
    ? (req.params.initiativeId[0] ?? "")
    : (req.params.initiativeId ?? "");
  const initiative = getInitiativeById(initiativeId);

  if (!isPublicCivicArchiveRoot(initiative)) {
    res.status(404).json(createFailureResponse("Initiative not found."));
    return;
  }

  const lifecycle = await getCivicArchiveLifecycleRecord(initiativeId);
  const records = listPublicCivicArchiveForInitiative(initiativeId);
  const latest = await getLatestPublishedPublicCivicArchiveForInitiative(initiativeId);
  const metrics = await computePublicCivicArchiveMetrics();

  res.json(
    createSuccessResponse(records, "Initiative civic archive records loaded.", {
      metrics,
      latestArchiveRecordId: latest?.archiveRecordId ?? null,
      lifecycle,
    }),
  );
});

export const publicCivicArchiveByImpactRouter = Router();

publicCivicArchiveByImpactRouter.get("/:impactId/civic-archive", ordinaryPublicNoStore, async (req, res) => {
  const impactId = Array.isArray(req.params.impactId)
    ? (req.params.impactId[0] ?? "")
    : (req.params.impactId ?? "");
  const impact = getImpactById(impactId);

  if (
    !impact ||
    impact.status === "draft" ||
    !isPublicCivicArchiveRoot(getInitiativeById(impact.initiativeId))
  ) {
    res.status(404).json(createFailureResponse("Public impact record not found."));
    return;
  }

  const impactArchive = await getPublishedPublicCivicArchiveForImpact(impactId);
  const projection = impactArchive?.initiativeId === impact.initiativeId ? impactArchive : null;
  const lifecycle = await getCivicArchiveLifecycleRecord(impact.initiativeId);

  if (!projection && !lifecycle) {
    res.status(404).json(createFailureResponse("Public civic archive record is not available."));
    return;
  }

  res.json(
    createSuccessResponse(lifecycle ?? projection, "Public civic archive record loaded.", {
      projection,
    }),
  );
});

export default publicCivicArchivePublicRouter;
