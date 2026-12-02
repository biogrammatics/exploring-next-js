import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth-guards";
import { getVectors, type TwistEnv } from "@/lib/twist";

/** Debug routes default to staging; `?env=production` opts in explicitly. */
function envFromQuery(request: NextRequest): TwistEnv {
  return request.nextUrl.searchParams.get("env") === "production"
    ? "production"
    : "staging";
}

export async function GET(request: NextRequest) {
  const guard = await requireAdmin();
  if (guard.response) return guard.response;

  try {
    const result = await getVectors(envFromQuery(request));
    return NextResponse.json(result);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Unknown error" },
      { status: 500 }
    );
  }
}
