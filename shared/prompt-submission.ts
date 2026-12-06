export type PromptDeliveryStatus = "pending" | "sending" | "sent" | "failed" | "review";

export type PromptSubmissionReceipt = {
  id: string;
  status: PromptDeliveryStatus;
};

export type PromptSubmissionResult = {
  balance: number;
  promptCost: number;
  remainingToday: number;
  submission: PromptSubmissionReceipt;
};

export function isPromptDeliveryUnresolved(status: PromptDeliveryStatus): boolean {
  return status === "pending" || status === "sending" || status === "review";
}
