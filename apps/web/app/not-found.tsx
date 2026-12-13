import Link from "next/link";

export default function NotFound() {
  return (
    <main className="mx-auto max-w-2xl p-8">
      <h1 className="text-2xl font-semibold">Page not found</h1>
      <p className="mt-4">
        <Link href="/" className="underline">
          Back to the home page
        </Link>
      </p>
    </main>
  );
}
