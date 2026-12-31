"use client";

import { AdminAccessGate } from "../../../../features/administration/components/AdminAccessGate";
import { AdminViewsCivicActivitySection } from "../../../../features/administration/components/AdminViewsCivicActivitySection";

export default function AdminViewsCivicActivityPage() {
  return (
    <AdminAccessGate>{(user) => <AdminViewsCivicActivitySection user={user} />}</AdminAccessGate>
  );
}
