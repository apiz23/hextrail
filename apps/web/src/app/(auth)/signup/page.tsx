import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Hexagon } from "lucide-react";

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { SignupForm } from "@/app/(auth)/signup/signup-form";
import { isSignupAllowed } from "@/lib/auth/cookie";
import { getSession } from "@/lib/auth/session";
import { safeNext } from "@/lib/auth/next-path";

export const metadata: Metadata = {
  title: "Create account",
};

export default async function SignupPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  if (!isSignupAllowed()) redirect("/login");

  const session = await getSession();
  if (session) redirect("/overview");

  const params = await searchParams;

  return (
    <div className="flex flex-1 items-center justify-center px-4 py-10">
      <Card className="w-full max-w-sm">
        <CardHeader className="space-y-2">
          <span
            aria-hidden="true"
            className="grid size-9 place-items-center rounded-lg bg-primary text-primary-foreground"
          >
            <Hexagon className="size-5" />
          </span>
          <CardTitle className="text-xl">Create your account</CardTitle>
          <CardDescription>
            Start recording and inspecting AI agent traces locally.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <SignupForm next={safeNext(params.next)} />
        </CardContent>
      </Card>
    </div>
  );
}
