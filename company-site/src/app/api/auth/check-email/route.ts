import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { normalizeEmail } from "@/lib/identity";
import { rateLimitResponse, RATE_LIMITS } from "@/lib/rate-limit";
import { BODY_LIMITS, readJsonBody } from "@/lib/request-body";

export async function POST(request: NextRequest) {
  try {
    const limited = rateLimitResponse(RATE_LIMITS.checkEmail, request.headers);
    if (limited) return limited;

    const body = await readJsonBody<{ email?: unknown }>(
      request,
      BODY_LIMITS.small
    );
    if (body.response) return body.response;
    const { email } = body.value;

    if (!email || typeof email !== "string") {
      return NextResponse.json(
        { error: "Email is required" },
        { status: 400 }
      );
    }

    const normalizedEmail = normalizeEmail(email);

    // Check if this is a primary account email
    const existingUser = await prisma.user.findUnique({
      where: { email: normalizedEmail },
      select: { id: true },
    });

    if (existingUser) {
      return NextResponse.json({
        exists: true,
        type: "primary",
      });
    }

    // Check if this is an authorized team email
    const authorizedEmail = await prisma.authorizedEmail.findFirst({
      where: {
        email: normalizedEmail,
        status: "ACTIVE",
      },
      select: {
        id: true,
        user: {
          select: {
            email: true,
          },
        },
      },
    });

    if (authorizedEmail) {
      return NextResponse.json({
        exists: true,
        type: "team",
        // Don't expose the actual account email for security
      });
    }

    // Check if there's a pending invitation
    const pendingInvite = await prisma.authorizedEmail.findFirst({
      where: {
        email: normalizedEmail,
        status: "PENDING",
      },
      select: { id: true },
    });

    if (pendingInvite) {
      return NextResponse.json({
        exists: false,
        pendingInvite: true,
      });
    }

    return NextResponse.json({
      exists: false,
    });
  } catch (error) {
    console.error("Error checking email:", error);
    return NextResponse.json(
      { error: "Failed to check email" },
      { status: 500 }
    );
  }
}
