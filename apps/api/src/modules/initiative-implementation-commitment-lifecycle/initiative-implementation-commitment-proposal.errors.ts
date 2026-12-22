const proposalActionFailures = {
  notFound: {
    status: 404,
    code: "IMPLEMENTATION_COMMITMENT_NOT_FOUND",
    message: "Implementation commitment not found.",
  },
  forbidden: {
    status: 403,
    code: "IMPLEMENTATION_COMMITMENT_FORBIDDEN",
    message: "You do not have access to this implementation commitment.",
  },
  alreadyAccepted: {
    status: 409,
    code: "IMPLEMENTATION_COMMITMENT_ALREADY_ACCEPTED",
    message: "This implementation commitment has already been accepted.",
  },
  cannotDeclineAccepted: {
    status: 409,
    code: "IMPLEMENTATION_COMMITMENT_ALREADY_ACCEPTED",
    message: "An accepted implementation commitment cannot be declined.",
  },
  alreadyDeclined: {
    status: 409,
    code: "IMPLEMENTATION_COMMITMENT_ALREADY_DECLINED",
    message: "This implementation commitment has already been declined.",
  },
  cannotAcceptDeclined: {
    status: 409,
    code: "IMPLEMENTATION_COMMITMENT_ALREADY_DECLINED",
    message: "A declined implementation commitment cannot be accepted without a new proposal.",
  },
  cannotAcceptNonProposal: {
    status: 409,
    code: "IMPLEMENTATION_COMMITMENT_PROPOSAL_UNAVAILABLE",
    message: "Only a proposed commitment can be accepted.",
  },
  cannotDeclineNonProposal: {
    status: 409,
    code: "IMPLEMENTATION_COMMITMENT_PROPOSAL_UNAVAILABLE",
    message: "Only a proposed commitment can be declined.",
  },
  transferUnavailable: {
    status: 409,
    code: "IMPLEMENTATION_COMMITMENT_TRANSFER_UNAVAILABLE",
    message: "This commitment transfer is no longer available.",
  },
} as const;

type ProposalActionFailure = (typeof proposalActionFailures)[keyof typeof proposalActionFailures];

export class ImplementationCommitmentProposalActionError extends Error {
  readonly code: ProposalActionFailure["code"];
  readonly status: ProposalActionFailure["status"];

  constructor(reason: keyof typeof proposalActionFailures) {
    const { message, status, code } = proposalActionFailures[reason];
    super(message);
    this.name = "ImplementationCommitmentProposalActionError";
    this.status = status;
    this.code = code;
  }
}
