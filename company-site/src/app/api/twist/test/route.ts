import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth-guards";
import { testConnection, type TwistEnv } from "@/lib/twist";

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
    const result = await testConnection(envFromQuery(request));
    return NextResponse.json(result);
  } catch (error) {
    return NextResponse.json(
      {
        status: 500,
        data: { error: error instanceof Error ? error.message : "Unknown error" },
        config: {
          email: process.env.TWIST_API_EMAIL || "(not set)",
          baseUrl: process.env.TWIST_API_BASE_URL || "(not set)",
          emailSource: process.env.TWIST_API_EMAIL ? "env" : "fallback",
          authTokenSet: !!process.env.TWIST_AUTH_TOKEN,
          endUserTokenSet: !!process.env.TWIST_END_USER_TOKEN,
        },
      },
      { status: 500 }
    );
  }
}
