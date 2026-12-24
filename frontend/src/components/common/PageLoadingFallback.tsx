import React from "react";

export function PageLoadingFallback() {
  return (
    <div
      className="w-full max-w-6xl mx-auto p-4 sm:p-6 space-y-5 animate-pulse"
      aria-busy="true"
      aria-label="Loading page"
    >
      {/* Header skeleton */}
      <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-5 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 flex-1">
          <div className="w-11 h-11 rounded-xl bg-[#E8E2D5] shrink-0" />
          <div className="space-y-2 flex-1 max-w-sm">
            <div className="h-5 w-48 rounded-lg bg-[#E8E2D5]" />
            <div className="h-3.5 w-64 rounded-lg bg-[#EFEAE0]" />
          </div>
        </div>
        <div className="h-9 w-24 rounded-xl bg-[#EFEAE0] shrink-0" />
      </div>

      {/* KPI cards skeleton */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {Array.from({ length: 3 }).map((_, i) => (
          <div
            key={i}
            className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-4 space-y-3"
          >
            <div className="h-3.5 w-24 rounded-md bg-[#EFEAE0]" />
            <div className="h-7 w-16 rounded-lg bg-[#E8E2D5]" />
          </div>
        ))}
      </div>

      {/* Main list / card grid skeleton */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div
            key={i}
            className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-5 space-y-3"
          >
            <div className="flex items-center justify-between">
              <div className="h-5 w-24 rounded-full bg-[#E8E2D5]" />
              <div className="h-4 w-16 rounded-full bg-[#EFEAE0]" />
            </div>
            <div className="h-5 w-3/4 rounded-lg bg-[#E8E2D5]" />
            <div className="h-3.5 w-1/2 rounded-lg bg-[#EFEAE0]" />
            <div className="h-10 w-full rounded-xl bg-[#EFEAE0]" />
          </div>
        ))}
      </div>
    </div>
  );
}
