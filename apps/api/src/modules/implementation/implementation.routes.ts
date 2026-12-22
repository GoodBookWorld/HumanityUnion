import { Router } from "express";

import { ordinaryPublicNoStore } from "../../shared/ordinary-public-no-store.js";
import {
  addMilestoneHandler,
  addPhaseHandler,
  archiveImplementationHandler,
  attachEvidenceHandler,
  createImplementationHandler,
  getImplementationByCollectiveDecisionHandler,
  getImplementationByCommitmentHandler,
  getImplementationByInitiativeHandler,
  getImplementationByPetitionHandler,
  getImplementationHandler,
  listImplementationsHandler,
  patchImplementationHandler,
  recordAchievementHandler,
  startImplementationHandler,
  updateMilestoneHandler,
  updatePhaseHandler,
} from "./implementation.controller.js";

const implementationRouter = Router();

implementationRouter.get("/", ordinaryPublicNoStore, listImplementationsHandler);
implementationRouter.get("/by-initiative/:initiativeId", ordinaryPublicNoStore, getImplementationByInitiativeHandler);
implementationRouter.get(
  "/by-collective-decision/:decisionId",
  ordinaryPublicNoStore,
  getImplementationByCollectiveDecisionHandler,
);
implementationRouter.get("/by-petition/:petitionId", ordinaryPublicNoStore, getImplementationByPetitionHandler);
implementationRouter.get("/by-commitment/:commitmentId", ordinaryPublicNoStore, getImplementationByCommitmentHandler);
implementationRouter.get("/:implementationId", ordinaryPublicNoStore, getImplementationHandler);
implementationRouter.post("/", createImplementationHandler);
implementationRouter.patch("/:implementationId", patchImplementationHandler);
implementationRouter.post("/:implementationId/start", startImplementationHandler);
implementationRouter.post("/:implementationId/phases", addPhaseHandler);
implementationRouter.patch("/:implementationId/phases/:phaseId", updatePhaseHandler);
implementationRouter.post("/:implementationId/milestones", addMilestoneHandler);
implementationRouter.patch("/:implementationId/milestones/:milestoneId", updateMilestoneHandler);
implementationRouter.post("/:implementationId/achievements", recordAchievementHandler);
implementationRouter.post(
  "/:implementationId/achievements/:achievementId/evidence",
  attachEvidenceHandler,
);
implementationRouter.post("/:implementationId/archive", archiveImplementationHandler);

export default implementationRouter;
