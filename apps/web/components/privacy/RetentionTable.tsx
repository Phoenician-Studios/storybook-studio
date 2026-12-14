import type { RetentionRow } from "@storybook-studio/policy";

// The retention schedule as a table (SS-163, SS-115), rendered from the one
// source the retention jobs read (packages/policy retention.ts), on the
// direct notice and the online privacy notice. Plain server-rendered markup.

export function RetentionTable({ rows }: { readonly rows: readonly RetentionRow[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-left text-[15px] leading-relaxed text-ink-muted">
        <thead>
          <tr className="border-b border-line text-ink">
            <th scope="col" className="py-2 pr-4 font-semibold">
              Information
            </th>
            <th scope="col" className="py-2 pr-4 font-semibold">
              Kept for
            </th>
            <th scope="col" className="py-2 font-semibold">
              How it’s deleted
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id} className="border-b border-line align-top">
              <th scope="row" className="py-2 pr-4 font-normal">
                {row.data}
              </th>
              <td className="py-2 pr-4">{row.keptFor}</td>
              <td className="py-2">{row.deletion}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
