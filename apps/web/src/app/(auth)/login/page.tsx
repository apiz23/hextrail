import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Hexagon } from "lucide-react";

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
} from "@/components/ui/card";
import { LoginForm } from "@/app/(auth)/login/login-form";
import { isSignupAllowed } from "@/lib/auth/cookie";
import { getSession } from "@/lib/auth/session";
import { safeNext } from "@/lib/auth/next-path";

export const metadata: Metadata = {
  title: "Sign in",
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  const session = await getSession();
  if (session) redirect("/overview");

  const params = await searchParams;

  // The `(auth)` layout supplies the full-height column, so this only has to
  // centre the card inside it. Previously this said `min-h-[80vh]` because the
  // root layout wrapped it in a shell with a 56px top bar; there is no bar now.
  return (
    <div className="flex flex-1 items-center justify-center px-4 py-10">
      <Card className="w-full max-w-sm">
        <CardHeader className="space-y-2">
          <Link
            href="/"
            aria-label="Back to Hextrail home"
            className="grid size-9 place-items-center rounded-lg bg-primary text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Hexagon aria-hidden="true" className="size-5" />
          </Link>
          <h1 className="font-heading text-xl font-bold leading-snug tracking-tight">
            Sign in to Hextrail
          </h1>
          <CardDescription>
            Your traces are private to your account.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <LoginForm
            next={safeNext(params.next)}
            signupAllowed={isSignupAllowed()}
          />
        </CardContent>
      </Card>
    </div>
  );
}
