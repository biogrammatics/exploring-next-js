import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth-guards";
import { describeConstruct, type TwistEnv } from "@/lib/twist";

/** Debug routes default to staging; `?env=production` opts in explicitly. */
function envFromQuery(request: NextRequest): TwistEnv {
  return request.nextUrl.searchParams.get("env") === "production"
    ? "production"
    : "staging";
}

export async function GET(request: NextRequest) {
  const guard = await requireAdmin();
  if (guard.response) return guard.response;

  const constructId = request.nextUrl.searchParams.get("id");
  if (!constructId) {
    return NextResponse.json(
      { error: "Construct ID is required (?id=...)" },
      { status: 400 }
    );
  }

  try {
    const result = await describeConstruct(constructId, envFromQuery(request));
    return NextResponse.json(result);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Unknown error" },
      { status: 500 }
    );
  }
}
