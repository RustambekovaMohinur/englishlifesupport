import React from "react";

export function SkeletonCardGrid({ count = 4 }: { count?: number }) {
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 animate-pulse" aria-busy="true" aria-label="Loading content">
      {Array.from({ length: count }).map((_, idx) => (
        <div
          key={idx}
          className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-5 space-y-4"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="h-5 w-24 rounded-full bg-[#E8E2D5]" />
            <div className="h-4 w-16 rounded-full bg-[#EFEAE0]" />
          </div>
          <div className="space-y-2">
            <div className="h-5 w-3/4 rounded-lg bg-[#E8E2D5]" />
            <div className="h-3.5 w-1/2 rounded-lg bg-[#EFEAE0]" />
          </div>
          <div className="h-10 w-full rounded-xl bg-[#EFEAE0]" />
        </div>
      ))}
    </div>
  );
}

export function SkeletonListRows({ count = 5 }: { count?: number }) {
  return (
    <div className="space-y-3 animate-pulse" aria-busy="true" aria-label="Loading list">
      {Array.from({ length: count }).map((_, idx) => (
        <div
          key={idx}
          className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-4 flex items-center justify-between gap-4"
        >
          <div className="flex items-center gap-3 flex-1 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-[#E8E2D5] shrink-0" />
            <div className="space-y-2 flex-1 min-w-0">
              <div className="h-4 w-2/3 max-w-[260px] rounded-md bg-[#E8E2D5]" />
              <div className="h-3 w-1/2 max-w-[180px] rounded-md bg-[#EFEAE0]" />
            </div>
          </div>
          <div className="h-8 w-20 rounded-xl bg-[#EFEAE0] shrink-0" />
        </div>
      ))}
    </div>
  );
}

export function SkeletonWorkspace() {
  return (
    <div className="max-w-6xl mx-auto space-y-4 pb-10 animate-pulse" aria-busy="true" aria-label="Loading workspace">
      <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-4 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-[#E8E2D5]" />
          <div className="space-y-2">
            <div className="h-3.5 w-20 rounded-full bg-[#EFEAE0]" />
            <div className="h-5 w-48 rounded-lg bg-[#E8E2D5]" />
          </div>
        </div>
        <div className="flex items-center gap-2">
          <div className="h-9 w-20 rounded-xl bg-[#EFEAE0]" />
          <div className="h-9 w-20 rounded-xl bg-[#EFEAE0]" />
        </div>
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-6 rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-5 space-y-3">
          <div className="h-4 w-32 rounded-md bg-[#E8E2D5]" />
          <div className="h-3.5 w-full rounded-md bg-[#EFEAE0]" />
          <div className="h-3.5 w-11/12 rounded-md bg-[#EFEAE0]" />
          <div className="h-3.5 w-5/6 rounded-md bg-[#EFEAE0]" />
          <div className="h-3.5 w-full rounded-md bg-[#EFEAE0]" />
          <div className="h-3.5 w-4/5 rounded-md bg-[#EFEAE0]" />
        </div>
        <div className="lg:col-span-6 rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-5 space-y-3">
          <div className="h-4 w-36 rounded-md bg-[#E8E2D5]" />
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="rounded-xl border border-[#E5DEC9] bg-[#F7F4EE] p-3.5 space-y-2">
              <div className="h-4 w-3/4 rounded-md bg-[#E8E2D5]" />
              <div className="h-10 w-full rounded-lg bg-[#FFFFFF]" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
