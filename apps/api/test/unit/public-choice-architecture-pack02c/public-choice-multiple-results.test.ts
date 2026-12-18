import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { InitiativeDecisionVote } from "@hu/types";

import { buildBallotAggregates } from "../../../src/modules/initiative-decision-vote/initiative-decision-vote-ballot-aggregates.js";
import { generatePublicChoiceResultsPdfBuffer } from "../../../src/modules/public-choice-results-retention/public-choice-results-pdf-export.service.js";
import type { PublicChoiceResultsSnapshot } from "../../../src/modules/public-choice-results-retention/public-choice-results-snapshot.mongo-document.js";

const now = "2026-01-02T03:04:05.000Z";

function vote(
  identity: string,
  ballot: Pick<InitiativeDecisionVote, "choice" | "candidateId" | "candidateIds">,
  category: NonNullable<InitiativeDecisionVote["voterCategory"]> = "participant",
): InitiativeDecisionVote {
  return {
    voteId: `private-vote-${category}-${identity}`,
    decisionId: "election-decision",
    ...(category === "visitor" ? { visitorKey: identity } : { participantId: identity }),
    ...ballot,
    voterCategory: category,
    transparencyCohort: category === "member" ? "verified" : "unverified",
    castAt: now,
    updatedAt: now,
    version: 1,
  };
}

const multi = (votes: InitiativeDecisionVote[], candidateIds: string[]) =>
  buildBallotAggregates({ ballotMode: "SELECT_MULTIPLE_CANDIDATES", votes, candidateIds });

describe("Public Choice multi-candidate result aggregation", () => {
  it("counts legacy selections and uses effective voters (including abstain) as the denominator", () => {
    const votes = [
      vote("private-key", { choice: "candidate", candidateIds: ["B", "A", "A"] }, "visitor"),
      vote("private-key", { choice: "candidate", candidateIds: ["A", "C", "B"] }),
      vote("private-member", { choice: "candidate", candidateIds: ["B", "A"] }, "member"),
      vote("private-abstainer", { choice: "abstain" }),
      vote("private-empty", { choice: "candidate", candidateIds: [] }),
      vote("private-blank", { choice: "candidate", candidateIds: ["", " "] }),
      vote("private-legacy", { choice: "candidate", candidateId: "C" }),
      vote("private-supporter", { choice: "support" }),
    ];
    const roster = ["E", "D", "C", "B", "A"];
    const aggregates = multi(votes, roster);

    assert.deepEqual(aggregates, {
      ballotMode: "SELECT_MULTIPLE_CANDIDATES",
      totalCandidateSelections: 8,
      totalEffectiveVoters: 5,
      abstain: 1,
      abstainPercentage: 20,
      candidates: [
        { candidateId: "A", count: 3, percentage: 60, rank: 1, isTie: true },
        { candidateId: "B", count: 3, percentage: 60, rank: 1, isTie: true },
        { candidateId: "C", count: 2, percentage: 40, rank: 3, isTie: false },
        { candidateId: "D", count: 0, percentage: 0, rank: 4, isTie: true },
        { candidateId: "E", count: 0, percentage: 0, rank: 4, isTie: true },
      ],
      participationBreakdown: {
        visitors: 1,
        participants: 3,
        members: 1,
        totalEffectiveVoters: 5,
        visitorPercentage: 20,
        participantPercentage: 60,
        memberPercentage: 20,
      },
    });
    assert.deepEqual(multi([...votes].reverse(), [...roster].reverse()), aggregates);
    assert.doesNotMatch(
      JSON.stringify(aggregates),
      /private-|voteId|participantId|visitorKey|candidateIds/,
    );
  });

  it("counts both stored ballot shapes at most once in single-candidate results", () => {
    const aggregates = buildBallotAggregates({
      ballotMode: "SELECT_ONE_CANDIDATE",
      candidateIds: ["A", "B", "C"],
      votes: [
        vote("private-scalar", { choice: "candidate", candidateId: "A" }),
        vote("private-array", { choice: "candidate", candidateIds: ["B"] }),
        vote("private-oversized", { choice: "candidate", candidateIds: ["B", "C"] }),
      ],
    });
    assert.equal(aggregates.ballotMode, "SELECT_ONE_CANDIDATE");
    assert.equal(aggregates.totalEffectiveVoters, 3);
    assert.deepEqual(aggregates.candidates.map(({ candidateId, count }) => [candidateId, count]), [
      ["B", 2], ["A", 1], ["C", 0],
    ]);
  });

  it("reports all zero-count candidates and handles abstain-only participation", () => {
    const rows = [
      { candidateId: "A", count: 0, percentage: 0, rank: 1, isTie: true },
      { candidateId: "B", count: 0, percentage: 0, rank: 1, isTie: true },
    ];
    const zero = multi([], ["B", "A"]);
    assert.equal(zero.ballotMode, "SELECT_MULTIPLE_CANDIDATES");
    assert.equal(zero.totalEffectiveVoters, 0);
    assert.equal(zero.totalCandidateSelections, 0);
    assert.equal(zero.abstainPercentage, 0);
    assert.deepEqual(zero.candidates, rows);

    const abstainOnly = multi(
      [vote("visitor-abstain", { choice: "abstain" }, "visitor")],
      ["B", "A"],
    );
    assert.equal(abstainOnly.ballotMode, "SELECT_MULTIPLE_CANDIDATES");
    assert.equal(abstainOnly.totalEffectiveVoters, 1);
    assert.equal(abstainOnly.totalCandidateSelections, 0);
    assert.equal(abstainOnly.abstainPercentage, 100);
    assert.deepEqual(abstainOnly.candidates, rows);
  });
});

function snapshotFor(
  ballotAggregates: PublicChoiceResultsSnapshot["ballotAggregates"],
): PublicChoiceResultsSnapshot {
  return {
    snapshotId: "snapshot-id",
    initiativeId: "election",
    decisionId: "election-decision",
    ballotMode: ballotAggregates.ballotMode,
    ballotAggregates,
    electionTitle: "Example Election",
    electionDescription: "",
    geographyLabel: "Example Region",
    votingCloseAt: now,
    expiresAt: "2026-01-05T03:04:05.000Z",
    frozenAt: now,
    totalEffectiveVoters: ballotAggregates.participationBreakdown.totalEffectiveVoters,
    candidates: [
      { candidateId: "A", initiativeId: "election", name: "Example Candidate", sortOrder: 0 },
    ],
    publicUrlPath: "/initiatives/public/election/election",
    disclaimer: "Community voting results",
  };
}

// PDFKit writes uncompressed WinAnsi text as hex strings in TJ operators.
function extractPdfText(pdf: Buffer): string {
  const contents = pdf.toString("latin1");
  assert.ok(contents.startsWith("%PDF-"));
  return [...contents.matchAll(/\[([^\]\r\n]+)\]\s+TJ/g)]
    .map(([, line]) =>
      [...line!.matchAll(/<([0-9a-f]+)>/gi)]
        .map(([, hex]) => Buffer.from(hex!, "hex").toString("latin1"))
        .join(""),
    )
    .join("\n");
}

describe("Public Choice final results PDF by ballot mode", () => {
  it("prints multi-candidate totals separately, shares ranks, and contains only public results", async () => {
    const aggregates = multi(
      [
        vote("private-visitor", { choice: "candidate", candidateIds: ["A", "B", "C"] }, "visitor"),
        vote("private-participant", { choice: "abstain" }),
      ],
      ["A", "B", "C"],
    );
    const text = extractPdfText(
      await generatePublicChoiceResultsPdfBuffer(snapshotFor(aggregates), { generatedAtIso: now }),
    );
    assert.match(text, /FINAL RESULTS/);
    assert.match(text, /Total effective voters: 2/);
    assert.match(text, /Total candidate selections: 3/);
    assert.match(text, /Percentages are based on effective voters\./);
    assert.match(text, /#1 \(tie\).*Example Candidate.*1 votes.*\(50\.0%\)/);
    assert.match(text, /Abstain: 1 \(50\.0%\)/);
    assert.match(text, /Community voting results/);
    assert.doesNotMatch(text, /private-|Support \/ Oppose/);
  });

  it("retains old single and support/oppose aggregates and PDF sections", async () => {
    const cases = [
      {
        mode: "SELECT_ONE_CANDIDATE" as const,
        ballot: { choice: "candidate" as const, candidateId: "A" },
        heading: /Candidate ranking/,
        result: /#1\s+Example Candidate.*1 votes.*\(100\.0%\)/,
      },
      {
        mode: "SUPPORT_OPPOSE" as const,
        ballot: { choice: "support" as const },
        heading: /Support \/ Oppose/,
        result: /Support: 1/,
      },
    ];
    for (const { mode, ballot, heading, result } of cases) {
      const aggregates = buildBallotAggregates({
        ballotMode: mode,
        votes: [vote("private-voter", ballot)],
        candidateIds: ["A"],
      });
      assert.equal(aggregates.ballotMode, mode);
      assert.equal("totalCandidateSelections" in aggregates, false);
      const text = extractPdfText(
        await generatePublicChoiceResultsPdfBuffer(snapshotFor(aggregates), {
          generatedAtIso: now,
        }),
      );
      assert.match(text, heading);
      assert.match(text, result);
      assert.doesNotMatch(text, /private-|Total candidate selections/);
    }
  });
});
