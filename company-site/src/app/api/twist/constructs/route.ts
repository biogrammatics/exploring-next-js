import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth-guards";
import { createConstruct, type TwistEnv } from "@/lib/twist";
import { createConstructSchema, formatZodError } from "@/lib/validations";

/** Debug routes default to staging; `?env=production` opts in explicitly. */
function envFromQuery(request: NextRequest): TwistEnv {
  return request.nextUrl.searchParams.get("env") === "production"
    ? "production"
    : "staging";
}

export async function POST(request: NextRequest) {
  const guard = await requireAdmin();
  if (guard.response) return guard.response;

  try {
    const raw = await request.json();
    const parsed = createConstructSchema.safeParse(raw);

    if (!parsed.success) {
      return NextResponse.json(formatZodError(parsed.error), { status: 400 });
    }

    const result = await createConstruct(parsed.data, envFromQuery(request));
    return NextResponse.json(result);
  } catch (error) {
    console.error("Twist construct creation error:", error);
    return NextResponse.json(
      { error: "Failed to create construct" },
      { status: 500 }
    );
  }
}
