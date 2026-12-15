"use client";

import { Suspense, useState, useEffect } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import { RequestLogger, CardSkeleton, SegmentedControl } from "@/shared/components";
import UsageStats from "@/shared/components/UsageStats";

const PERIODS = [
  { value: "today", label: "Today" },
  { value: "24h", label: "24h" },
  { value: "7d", label: "7D" },
  { value: "30d", label: "30D" },
  { value: "60d", label: "60D" },
  { value: "all", label: "All" },
];

export default function UsagePage() {
  return (
    <Suspense fallback={<CardSkeleton />}>
      <UsageContent />
    </Suspense>
  );
}

function UsageContent() {
  const searchParams = useSearchParams();
  const router = useRouter();

  const [period, setPeriod] = useState("today");
  const tabFromUrl = searchParams.get("tab");

  useEffect(() => {
    if (tabFromUrl === "details") {
      router.replace("/dashboard/journal");
    }
  }, [tabFromUrl, router]);

  if (tabFromUrl === "logs") {
    return (
      <div className="flex min-w-0 flex-col gap-6 px-1 sm:px-0">
        <RequestLogger />
      </div>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-6 px-1 sm:px-0">
      <div className="flex justify-end">
        <SegmentedControl
          options={PERIODS}
          value={period}
          onChange={setPeriod}
          size="sm"
          className="w-full sm:w-auto"
        />
      </div>

      <Suspense fallback={<CardSkeleton />}>
        <UsageStats period={period} setPeriod={setPeriod} hidePeriodSelector />
      </Suspense>
    </div>
  );
}
