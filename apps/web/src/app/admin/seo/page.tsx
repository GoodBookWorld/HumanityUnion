"use client";

import { Suspense } from "react";

import { AdminAccessGate } from "../../../features/administration/components/AdminAccessGate";
import { AdminSeoSection } from "../../../features/administration/components/AdminSeoSection";

export default function AdminSeoPage() {
  return (
    <AdminAccessGate>
      {(user) => (
        <Suspense>
          <AdminSeoSection user={user} />
        </Suspense>
      )}
    </AdminAccessGate>
  );
}
