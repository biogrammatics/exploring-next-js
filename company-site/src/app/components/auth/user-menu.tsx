import { auth, signOut } from "@/lib/auth";
import Link from "next/link";

/**
 * The account corner of the header.
 *
 * Two renderings of one piece of state, because the header has two layouts.
 * `inline` is the desktop row. `stacked` is what the phone menu drops down —
 * full-width rows, large enough to hit with a thumb, and the signed-in email
 * on its own line where there is room to read it. Before the phone menu
 * existed this block simply ran off the right edge of the screen, so on a
 * phone there was no way to sign in or out.
 */
export async function UserMenu({
  variant = "inline",
}: {
  variant?: "inline" | "stacked";
}) {
  const session = await auth();
  const stacked = variant === "stacked";

  if (!session?.user) {
    return (
      <Link
        href="/auth/signin"
        className={
          stacked
            ? "rounded-md px-2 py-3 text-base font-medium text-gray-800 hover:bg-black/5"
            : "text-sm font-medium text-gray-700 hover:text-gray-900"
        }
      >
        Sign In
      </Link>
    );
  }

  const isAdmin =
    session.user.role === "ADMIN" || session.user.role === "SUPER_ADMIN";

  if (stacked) {
    return (
      <div className="flex flex-col">
        {/*
          Shown in full here rather than truncated: on a phone this is the
          only confirmation of which account is signed in, and a long
          institutional address is exactly the one you need to check.
        */}
        <span className="px-2 py-1 text-sm break-all text-gray-500">
          {session.user.email}
        </span>
        <Link
          href="/account"
          className="rounded-md px-2 py-3 text-base font-medium text-gray-800 hover:bg-black/5"
        >
          Account
        </Link>
        {isAdmin && (
          <Link
            href="/admin"
            className="rounded-md px-2 py-3 text-base font-medium text-blue-600 hover:bg-black/5"
          >
            Admin
          </Link>
        )}
        <form
          action={async () => {
            "use server";
            await signOut({ redirectTo: "/" });
          }}
        >
          <button
            type="submit"
            className="w-full rounded-md px-2 py-3 text-left text-base font-medium text-gray-800 hover:bg-black/5"
          >
            Sign Out
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-4">
      {/*
        Hidden below xl and truncated above it. A signed-in address is the
        longest thing in the bar, and on a narrow laptop it was what pushed
        Sign Out off the end of the row. The bar itself gives way to the menu
        below lg: at md an admin's Account / Admin / Sign Out already ran off
        the edge even with the address hidden.
      */}
      <span className="hidden max-w-[14rem] truncate text-sm text-gray-600 xl:inline">
        {session.user.email}
      </span>

      <Link
        href="/account"
        className="text-sm font-medium text-gray-700 hover:text-gray-900"
      >
        Account
      </Link>

      {isAdmin && (
        <Link
          href="/admin"
          className="text-sm font-medium text-blue-600 hover:text-blue-800"
        >
          Admin
        </Link>
      )}

      <form
        action={async () => {
          "use server";
          await signOut({ redirectTo: "/" });
        }}
      >
        <button
          type="submit"
          className="text-sm font-medium text-gray-700 hover:text-gray-900"
        >
          Sign Out
        </button>
      </form>
    </div>
  );
}
