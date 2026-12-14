import type { DirectNotice as Notice } from "@/lib/consent/notice";

// The direct notice to parents (SS-61), shown in full before consent. Plain
// server-rendered text: no script, nothing third party.

export function DirectNotice({ notice, headingId }: { readonly notice: Notice; readonly headingId: string }) {
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4 rounded-[20px] border border-line bg-white p-6">
      <div className="flex flex-col gap-2">
        {notice.draft ? (
          <p className="self-start rounded-full bg-marigold/30 px-3 py-1 text-[13px] font-bold text-ink">
            Draft notice: wording pending legal review
          </p>
        ) : null}
        <h2 id={headingId} className="text-2xl font-semibold">
          {notice.title}
        </h2>
        <p className="leading-relaxed text-ink-muted">{notice.intro}</p>
      </div>
      {notice.sections.map((section) => (
        <div key={section.heading} className="flex flex-col gap-2">
          <h3 className="text-lg font-semibold">{section.heading}</h3>
          <ul className="flex list-disc flex-col gap-1.5 pl-5 leading-relaxed text-ink-muted">
            {section.items.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
          {section.table ? (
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
                  {section.table.map((row) => (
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
          ) : null}
        </div>
      ))}
      <p className="text-[13px] text-ink-muted">Notice version: {notice.version}</p>
    </section>
  );
}
