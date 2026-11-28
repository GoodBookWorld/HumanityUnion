"use client";

import { AdminAccessGate } from "../../../../features/administration/components/AdminAccessGate";
import { AdminViewsAssistantSection } from "../../../../features/administration/components/AdminViewsAssistantSection";

export default function AdminViewsAssistantPage() {
  return (
    <AdminAccessGate>{(user) => <AdminViewsAssistantSection user={user} />}</AdminAccessGate>
  );
}
