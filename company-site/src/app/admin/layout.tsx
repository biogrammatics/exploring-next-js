import { requireAdminPage, isSuperAdminRole } from "@/lib/auth-guards";
import { AdminSidebar } from "@/app/components/admin/admin-sidebar";

export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await requireAdminPage();
  const isSuperAdmin = isSuperAdminRole(session.user.role);

  return (
    <div className="flex min-h-[calc(100vh-65px)]">
      <AdminSidebar isSuperAdmin={isSuperAdmin} />
      {/*
        `main` needs its own ground, and this is the fix for AUDIT M59.

        Without it, anything a page renders outside a white card lands directly
        on the site's background video — which in practice is every admin
        page's <h1> and subtitle, in text-gray-900 on dark footage, reading as
        an invisible smudge. The same failure as the auth pages in d0c72c6,
        and it had been here as long as the admin section had.

        gray-50 rather than white, matching the sidebar: it makes one
        continuous console and gives the existing white cards their definition
        back, instead of white panels floating on a white field. The video is
        the public site's identity and has no business behind a tool whose job
        is reading tables.
      */}
      <main className="flex-1 p-8 bg-gray-50">{children}</main>
    </div>
  );
}
