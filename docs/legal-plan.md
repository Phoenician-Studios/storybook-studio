# Storybook Studio — Legal Workplan (v1)

*Working name. Draft dated 2026-12-11. Companion to `product-plan.md`.*

> **Not legal advice.** This is a planning document prepared by a non-lawyer to brief outside counsel. It summarizes public sources as of December 2026, and several of these laws are in active litigation or were recently amended. Every item marked **[ATTORNEY]** needs review by a licensed attorney before the company relies on it. Figures marked *(estimate)* are public figures, not quotes. Check everything against primary sources.

**Owner:** F = founder, A = attorney, V = vendor. **Priority:** P0 = blocks launch (or blocks that feature), P1 = at or soon after launch, P2/P3 = later.

---

## 1. One-page summary: the 10 most important items

1. **Full COPPA compliance before collecting any child data, including in any beta.** The service is directed to children, so the amended COPPA Rule applies in full. Compliance has been mandatory since April 22, 2026, with penalties up to $53,088 per violation ([Federal Register](https://www.federalregister.gov/documents/2025/04/22/2025-05904/childrens-online-privacy-protection-rule), [Davis Polk](https://www.davispolk.com/insights/client-update/ftc-prioritizes-coppa-enforcement-new-compliance-obligations-take-effect)). **[ATTORNEY]**
2. **Vendor map: "integral" vs. separate consent.** Each vendor that touches child data has to be classed. Disclosure for AI training, advertising or payment is never integral ([IAPP](https://iapp.org/news/a/top-5-impacts-of-the-new-coppa-rule)). **[ATTORNEY]**
3. **AI provider contracts:** no training, zero or minimal retention, use with minors permitted, and a DPA. Without these, Magic Polish, Story Coach and TTS can't ship.
4. **A written information security program and a posted, written retention policy.** Both are new COPPA duties.
5. **Voice, photos and faces.** Narration, author photos and photos of paper drawings are personal information and need consent, retention limits and deletion. The 2023 Alexa case ($25M) was about keeping children's voice data indefinitely ([DOJ](https://www.justice.gov/opa/pr/amazon-agrees-injunctive-relief-and-25-million-civil-penalty-alleged-violations-childrens)).
6. **Entity, IP assignment, trademark.** Form a Delaware C-corp, get IP assignments from all founders and contractors, and clear the name before building the brand. **[ATTORNEY]**
7. **ToS and content license.** The parent is the contracting party, the family keeps ownership, and the platform gets a narrow license to host, display and print. **[ATTORNEY]**
8. **State design codes.** Maryland's is in force, California's is partly in force after March 2026, and Vermont's takes effect **January 1, 2027** ([Loeb](https://www.loeb.com/en/insights/publications/2026/06/childrens-online-privacy-2026-state-app-store-design-code-and-social-media-laws)). **[ATTORNEY]**
9. **Safety operations before uploads go live:** CSAM detection and NCMEC reporting (expanded by the REPORT Act), an abuse-disclosure protocol, and a DMCA agent with a takedown policy.
10. **Insurance and a safe harbor.** Get cyber and tech E&O cover, and consider an FTC-approved COPPA safe harbor ([FTC list](https://www.ftc.gov/enforcement/coppa-safe-harbor-program)).

**Blockers that affect product design:**
- Consent must come before any child profile, upload, AI call, recording or cookie.
- Separate-consent toggles are part of the product's structure.
- No third-party analytics or ad SDKs on child surfaces.
- AI, TTS and image vendors that train on data or keep it are ruled out.
- Narration needs its own consent and deletion.
- No face recognition, and author photos are stripped from public copies.
- The gallery and share links need personal-information stripping and human review, with no likes or comments.
- Story Coach must stay a coach (no persona, memory or open chat).
- AI output must be labeled, the original kept, and AI use logged per book.
- Fan art must be blocked from print and gallery.
- Automated deletion must work at launch.

---

## 2. Research by topic

### 2.1 Company setup
- **Entity.** If the founders might raise, a Delaware C-corp is the usual choice; LLCs complicate venture rounds, option pools and QSBS. For stock issued after July 4, 2025, the OBBBA expanded the QSBS exclusion: partial exclusion from 3 years, a $15M cap and a $75M asset test ([Foley](https://www.foley.com/insights/publications/2025/07/one-big-beautiful-bill-updates-to-qualified-small-business-stock-rules-under-sect/)). **[ATTORNEY]**
- **Delaware costs.** The franchise tax minimum is $175 (authorized-shares method) or $400 (assumed-par method). The annual report fee is $50, and both are due March 1 ([Delaware](https://corp.delaware.gov/frtax/)).
- **Founder documents.**
  - Stock purchase agreements with vesting, and 83(b) elections (30-day deadline). **[ATTORNEY]**
  - A founders' agreement.
  - Invention and IP assignment agreements for all founders, employees and contractors. This is urgent if an agency builds the MVP.
- **Trademark.** Do a knockout search, then a clearance search **[ATTORNEY]** in Classes 9, 16, 41 and 42. The USPTO base fee is $350 per class, plus $100–$200 per class in surcharges for incomplete or free-form filings ([USPTO](https://www.uspto.gov/trademarks/fees-payment-information/summary-2025-trademark-fee-changes)). "Storybook Studio" is descriptive and likely crowded. Register domains *after* clearance.

### 2.2 Children's privacy: the amended COPPA Rule
The rule was published April 22, 2025, took effect June 23, 2025, and has been mandatory since April 22, 2026 ([Federal Register](https://www.federalregister.gov/documents/2025/04/22/2025-05904/childrens-online-privacy-protection-rule)).

- **Coverage.** Child profiles with no email still involve personal information: persistent identifiers, photos, voice, and story text or drawings that may contain names, faces or schools. A nickname-only design lowers risk but doesn't take the service outside COPPA.
- **Verifiable parental consent (VPC).**
  - Accepted methods include a card transaction with notice, a government ID check, knowledge-based questions, and the new face-match-to-ID and "text plus" methods ([Davis Polk](https://www.davispolk.com/insights/client-update/ftc-prioritizes-coppa-enforcement-new-compliance-obligations-take-effect)).
  - Text-based methods only work where the child's information is *not* disclosed ([Federal Register text](https://www.govinfo.gov/content/pkg/FR-2025-04-22/html/2025-05904.htm)).
  - We disclose to a POD printer and AI vendors, so plan on a Stripe card-based check or a consent vendor such as PRIVO. **[ATTORNEY]**
- **Separate consent for third-party disclosure.**
  - Disclosure *integral* to the service is exempt, but notice is still required.
  - Payment, advertising and AI training are never integral.
  - Whether something is integral is "fact-specific" ([IAPP](https://iapp.org/news/a/top-5-impacts-of-the-new-coppa-rule), [Latham](https://www.lw.com/en/insights/2025/05/ftc-publishes-updates-to-coppa-rule)).
  - Working classification below, all **[ATTORNEY]**:

| Vendor / flow | Likely class | Notes |
|---|---|---|
| POD printer, carrier | Integral | Send only the print PDF and the parent's address |
| Stripe | Integral | Handles the parent's data |
| Hosting, database, parent email | Integral / service provider | DPA and written security assurances |
| AI providers (LLM, image, TTS) for features the parent enables | Possibly integral, if no training or retention | **Uncertain.** The FTC hasn't addressed AI processing. Consider separate consent anyway; it fits the "Parents decide" AI levels |
| Any vendor that trains on data | Never integral | Don't use |
| Third-party analytics, pixels, attribution SDKs | Not integral | Keep off child surfaces. In the 2025 Apitor case, a third-party SDK collected children's data ([Davis Polk](https://www.davispolk.com/insights/client-update/ftc-prioritizes-coppa-enforcement-new-compliance-obligations-take-effect)) |
| Invited relatives, share links, public gallery | Disclosure / making publicly available | Parent consent at the moment of sharing. Strip personal information before anything goes public |

- **Notices.** The direct notice to parents must list the data collected, its uses, the identities or categories of recipients, and the purposes. The privacy policy repeats most of this and adds the retention policy ([Davis Polk](https://www.davispolk.com/insights/client-update/ftc-prioritizes-coppa-enforcement-new-compliance-obligations-take-effect)).
- **Retention policy (written and posted).** It must state purposes, the business need and deletion timeframes; indefinite retention is barred. Defaults to propose to counsel:
  - abandoned drafts deleted after 12 months
  - raw uploads deleted after processing
  - narration deleted with the book
  - AI logs kept for the shortest workable period
- **Information security program (written).** It needs a named coordinator, an annual risk assessment, safeguards and testing, an annual review, and written assurances from vendors.
- **Voice.** The new audio-file exception only covers audio collected *solely to respond to a child's specific request* and then deleted ([Hunton](https://www.hunton.com/privacy-and-cybersecurity-law-blog/ftc-publishes-final-coppa-rule-amendments)). Stored narration doesn't qualify: it needs VPC, a retention period and deletion on request.
- **Photos and biometrics.** An image of a child is personal information, and the amended rule adds biometric identifiers. Don't run face recognition. Character Keeper must work from drawings, not faces. Author photos should be parent-approved and kept out of public copies.
- **Age verification.** The FTC's February 2026 age-verification policy statement doesn't apply to child-directed services.
- **Federal bills.** COPPA 2.0 passed the Senate in March 2026, and the House passed the KIDS Act (KOSA plus COPPA 2.0) in June 2026. Neither was confirmed enacted ([Loeb](https://www.loeb.com/en/insights/publications/2026/06/childrens-online-privacy-in-2026-congress-stalls-again-ftc-signals-priorities)). **Monitor.**

### 2.3 State laws
- **California AADC: in litigation.**
  - On March 12, 2026, the Ninth Circuit vacated much of the injunction, including on the coverage definition and age estimation. The DPIA requirement stays enjoined, and summaries say dark-patterns and some data-use provisions do too. The mandate issued April 3, and the case is on remand ([Cooley](https://www.cooley.com/news/insight/2026/2026-03-30-netchoice-v-bonta-ninth-circuit-narrows-injunction-against-californias-ageappropriate-design-code-act), [Wiley via JD Supra](https://www.jdsupra.com/legalnews/injunction-on-california-aadc-partially-5164279/), [opinion](https://cdn.ca9.uscourts.gov/datastore/opinions/2026/03/12/25-2366.pdf)).
  - Summaries disagree on scope. **[ATTORNEY]** to check the docket.
  - Build to the code anyway: high-privacy defaults, no profiling, no engagement nudges.
- **Other design codes** ([Loeb](https://www.loeb.com/en/insights/publications/2026/06/childrens-online-privacy-2026-state-app-store-design-code-and-social-media-laws), [FPF](https://fpf.org/blog/vermont-and-nebraska-diverging-experiments-in-state-age-appropriate-design-codes/)):
  - Maryland: in force since October 1, 2024. Challenged, not enjoined.
  - Vermont: takes effect January 1, 2027. No business threshold, per Loeb.
  - Nebraska: broadened by LB 838 (effective July 17, 2026).
  - South Carolina: in force February 5, 2026. Challenged, not enjoined.
- **Other kids' privacy laws:** Connecticut (SB 1295 from July 1, 2026), Colorado, Montana, New York's Child Data Protection Act and Arkansas. Several have size thresholds. **[ATTORNEY]** to map which apply.
- **CCPA.** Regulations updated January 1, 2026 treat data of consumers under 16 as sensitive personal information when the business knows their age ([CPPA](https://www.cppa.ca.gov/announcements/2025/20250923.html)). The CCPA applies only above revenue or volume thresholds **[ATTORNEY]**. Design as if it applies, and never sell or share data.
- **Schools (Phase 3).**
  - FERPA's "school official" exception requires the school to have direct control over use and deletion.
  - The FTC did **not** codify COPPA's school-authorization exception in 2025; it still rests on guidance ([K-12 Dive](https://www.k12dive.com/news/new-coppa-rule-effective-date-2025-ftc/746406/)).
  - SOPIPA (California) and the laws modeled on it ban targeted ads, profiling and selling student data. Districts will require state data privacy agreements.
- **App stores (iPad).**
  - Texas SB 2420 is now enforced for new Texas Apple accounts. Apple offers the Declared Age Range API and parental-consent APIs ([Apple](https://developer.apple.com/news/?id=2ezb6jhj)).
  - Texas litigation continues, with Supreme Court petitions pending as of June 2026. Utah's law mostly takes effect May 6, 2027, and Louisiana's on July 1, 2027 ([Loeb](https://www.loeb.com/en/insights/publications/2026/06/childrens-online-privacy-2026-state-app-store-design-code-and-social-media-laws)).
  - Apple's Kids Category guideline text wasn't checked for this plan.

### 2.4 AI-specific
- **Provider terms.** Anthropic allows API use in products for minors only with safeguards (age verification, moderation, AI disclosure) and may audit ([Anthropic](https://support.claude.com/en/articles/9307344-responsible-use-of-anthropic-s-models-guidelines-for-organizations-serving-minors)). Check every LLM, image and TTS vendor's terms for minimum age and use with minors, training, retention, human review and sub-processors. This plan didn't check other vendors' terms.
- **FTC.** In September 2025 the FTC sent 6(b) orders to seven AI chatbot companies about harms to children and COPPA compliance ([FTC](https://www.ftc.gov/news-events/news/press-releases/2025/09/ftc-launches-inquiry-ai-chatbots-acting-companions)). Under COPPA, AI training is never integral. Not offering free-form chat is a major risk reducer.
- **CARU** will "strictly enforce" its guidelines on AI used in children's advertising and data collection (no blurring of real and imaginary, no AI-generated fake endorsers, VPC required), and it published a GenAI risk matrix ([Hunton](https://hunton.com/hunton-retail-law-resource/childrens-advertising-review-unit-issues-compliance-warning-on-ai-in-child-directed-advertising-and-data-collection), [Kelley Drye](https://www.kelleydrye.com/viewpoints/blogs/ad-law-access/caru-releases-a-risk-matrix-for-using-generative-ai-with-kids.md)).
- **State AI laws.**
  - **California SB 243 (companion chatbots):** in effect January 1, 2026, with a private right of action ([Perkins Coie](https://perkinscoie.com/insights/update/california-companion-chatbot-law-now-effect)). **[ATTORNEY]** to confirm Story Coach is outside it. Keep it free of a persona, relationship or memory.
  - **California AI Transparency Act:** operative August 2, 2026. Covered GenAI providers must embed latent disclosures in AI-generated or altered images, audio and video ([Morgan Lewis](https://www.morganlewis.com/pubs/2026/08/new-california-ai-disclosure-rules-become-operative)). Reported 2026 amendments (SB 1000) may drop the 1M-user threshold. **Uncertain. [ATTORNEY]** to say whether we are a provider or a licensee.
  - **Executive Order 14365** (December 2025) targets state AI laws but excludes child-safety laws from its proposed federal preemption ([White House](https://www.whitehouse.gov/presidential-actions/2025/12/eliminating-state-law-obstruction-of-national-artificial-intelligence-policy/)). Plan to comply with state law.
- **"Made by your child" claims.** Keep the "Story and art by Mia · polished with AI helpers" credit, and log AI use per book. Never market books as "100% made by your child" when AI helped, and use sample books in ads that reflect typical AI use (FTC Act Section 5, CARU).

### 2.5 Intellectual property
- **Ownership.** The child owns copyright in their own text and drawings. Contracts with minors are generally voidable, so the parent accepts the ToS for themselves and as guardian, and the company takes **no assignment**. Family books are likely joint works, so every contributor, including invited relatives, must grant the platform license. **[ATTORNEY]**
- **Platform license.** Non-exclusive and limited to hosting, processing (including by vendors), showing the book to authorized viewers, printing ordered copies and opt-in gallery display. It ends on deletion. Promotional use of any book needs separate, specific consent.
- **AI-assisted works.** The Copyright Office's January 2025 report says purely AI-generated material isn't protected. AI assistance doesn't bar protection, and human selection, arrangement or modification can be protected, but choosing among AI outputs alone isn't enough ([Copyright Office](https://copyright.gov/newsnet/2025/1060.html)). Tell families that the child's original stays protected and a "polished" version may be only partly protected.
- **Registration for families (optional).** Fees are $45 (Single) and $65 (Standard), with a 2026 fee revision pending ([fees](https://copyright.gov/about/fees.html)). AI content must be disclosed. Offer guidance only. **[ATTORNEY]**
- **Fan art.** Allow it in private books. Flag it and block it from print and the gallery, where the copyright and trademark risk sits with the company; POD partners' content policies also apply. **[ATTORNEY]**
- **DMCA.** Designate an agent ($6, renewed every 3 years) ([Copyright Office](https://copyright.gov/dmca-directory/faq.html)), and publish notice, counter-notice and repeat-infringer policies.

### 2.6 Moderation and safety
- **Section 230** doesn't cover federal criminal law or IP, and may not cover content our own AI tools create. **Unsettled. [ATTORNEY]**
- **CSAM.** 18 U.S.C. § 2258A requires reporting apparent CSAM to NCMEC. The REPORT Act (2024) added child sex trafficking and enticement to reporting, extended preservation to one year and raised fines ([Pub. L. 118-59](https://www.congress.gov/118/plaws/publ59/PLAW-118publ59.htm), [Thorn](https://www.thorn.org/blog/the-report-act-explained/)). Needed: hash-matching on uploads, a reporting and preservation SOP, and staff handling rules.
- **Abuse disclosures in stories.** Set up detection, trained review, escalation, and criteria for contacting the parent (who may be the risk) or authorities. Teachers are mandated reporters under state law. **[ATTORNEY]** and a child-safety expert.
- **Public gallery.** Parent opt-in, review before publishing, personal information stripped, no social metrics, and a report and takedown process.

### 2.7 Commerce
- **ToS.** The parent is the contracting party. Include the content license, an acceptable use policy, AI terms, co-author terms and an arbitration clause **[ATTORNEY]**.
- **Reprints.** Custom goods can be non-returnable, but reprint defective or damaged books. Pass defect costs back to the POD partner by contract.
- **Mail Order Rule.** Have a reasonable basis for every ship time; without a stated time, it's 30 days. On delay, offer the customer consent or a prompt refund (gift cards don't count as refunds) ([FTC guide](https://ftc.gov/business-guidance/resources/business-guide-ftcs-mail-internet-or-telephone-order-merchandise-rule)). Automate delay notices.
- **Sales tax.** Physical books trigger economic nexus. Use Stripe Tax, and have a CPA review nexus.
- **Subscriptions.** Click-to-Cancel was vacated on July 8, 2025, but ROSCA and state auto-renewal laws still apply ([WilmerHale](https://www.wilmerhale.com/insights/client-alerts/20250801-eighth-circuit-vacates-the-ftcs-click-to-cancel-rule-but-federal-and-state-regulators-likely-to-remain-active)). **[ATTORNEY]** to check California's current auto-renewal law; not checked for this plan.
- **Gift cards and credits.** Federal gift card rules (CARD Act, Regulation E) and state unclaimed-property laws may apply depending on how "book credits" are structured. **[ATTORNEY]**
- **Marketing.**
  - Market to parents only, following CARU.
  - Influencers need material-connection disclosures.
  - The Consumer Reviews Rule bans fake or AI-written reviews, with civil penalties ([FTC](https://www.ftc.gov/news-events/news/press-releases/2024/08/federal-trade-commission-announces-final-rule-banning-fake-reviews-testimonials), [Venable](https://www.venable.com/insights/publications/2025/12/ftc-signals-heightened-enforcement-of-new)).

### 2.8 Vendor contracts (DPAs)
Require from the POD printer, AI, hosting, moderation and email vendors:
1. Processing only to provide the service. No sale, profiling or ads.
2. **No training** on inputs or outputs, and a stated, minimal retention period.
3. Written security commitments and breach notice within a fixed number of hours.
4. A sub-processor list, change notices and flow-down of terms.
5. Deletion at contract end or on request, with certification. Help with parent requests.
6. SOC 2 or ISO reports, or audit rights.
7. For the POD printer: destroy files after fulfillment, no reuse for samples, no contact with customers.
8. Cooperation on CSAM and illegal content, and indemnities and liability caps that cover data breaches.
9. For schools: FERPA direct-control and state student-privacy terms.

Large AI vendors often won't negotiate, so pick vendors whose standard terms already meet items 1, 2 and 5.

### 2.9 Accessibility and international
- **ADA.** There is no Title III web regulation; private suits rely on WCAG 2.1 AA in practice. DOJ's Title II rule for public entities (WCAG 2.1 AA) now has compliance dates of April 2027 and April 2028, which affects **school** buyers ([Federal Register](https://www.federalregister.gov/documents/2026/04/20/2026-07663/extension-of-compliance-dates-for-nondiscrimination-on-the-basis-of-disability-accessibility-of-web)). Districts will ask for a VPAT. A drawing canvas needs accessible alternatives.
- **International.** GDPR Article 8 sets the consent age between 13 and 16 depending on the member state, and the UK ICO's Children's Code and the EU AI Act add further duties. Do a separate review before any non-US launch. **[ATTORNEY]**

### 2.10 Insurance and certification
- **Premiums** *(estimates, broker-sourced)*:
  - Startup medians of about $2,900/yr for cyber and $3,700/yr for E&O (Vouch, via [Quotesweep](https://www.quotesweep.com/blog/tech-startup-insurance-cost)).
  - Tech averages of about $2,150 for cyber and $1,320 for E&O ([Insureon](https://www.insureon.com/small-business-insurance/cyber-liability/cost)).
  - A pre-seed cyber median of about $2,000 ([NerdWallet](https://www.nerdwallet.com/business/insurance/learn/business-data-breach-insurance)).
- **What to check:** whether fines and penalties are covered, and any privacy or biometric exclusions. Confirm the POD partner carries product liability and names us as additional insured. Add D&O after raising.
- **Safe harbors.** The FTC-approved programs are CARU, ESRB, iKeepSafe, kidSAFE, PRIVO and TRUSTe ([FTC](https://www.ftc.gov/enforcement/coppa-safe-harbor-program)). No public pricing was found, so get quotes.

---

## 3. Phased checklist

### Phase 1 — MVP launch
| What | Why | Owner | Cost *(estimate)* | Pri |
|---|---|---|---|---|
| Privacy policy, children's notice, direct notice, consent copy | COPPA | A | Counsel | P0 |
| Consent before any child data; separate toggles; parent dashboard to review, delete and revoke | COPPA | F | Engineering | P0 |
| Written security program | COPPA | F + consultant | Quote | P0 |
| Posted retention schedule plus deletion jobs | COPPA | F + A | — | P0 |
| DPAs and no-training terms signed with all vendors | COPPA vendor assurances | F + A + V | — | P0 |
| ToS, co-author terms, content license | Rights to print and display | A | Counsel | P0 |
| AI policy, labels, per-book AI log, credits; review marketing claims | FTC Section 5, CARU | F + A | — | P0 |
| Content policy; personal-information text filter; image moderation; CSAM hashing; NCMEC SOP; abuse protocol | § 2258A, safety | F + V + A | Vendor | P0 |
| DMCA agent, policy, fan-art print block | § 512 safe harbor | F + A | $6 | P0 |
| Ship-date logic, delay notices, reprint policy, Stripe Tax | Mail Order Rule, tax | F + CPA | Stripe fees | P0 |
| State design-code review; internal risk assessment on file | CA/MD/VT/NE/SC | A + F | Counsel | P0 |
| Network audit: no third-party SDKs on child surfaces | COPPA | F | — | P0 |
| Bind cyber and E&O; check POD partner's product liability | Risk transfer | F | ~$2k–$7k/yr combined | P1 |
| WCAG 2.1 AA audit of parent flows | ADA | F | Quote | P1 |
| Apply to a safe harbor program | Compliance and trust | F | Quote | P1 |
| Marketing rules (parents only, influencer disclosures, reviews) | FTC, CARU | F + A | — | P1 |

### Setup follow-ups (after the core MVP build)
These come after the core build work. The P0 items still have to be done before the MVP launches.

| What | Why | Owner | Cost *(estimate)* | Pri |
|---|---|---|---|---|
| Delaware C-corp, vesting, 83(b), founder IP assignment | Clean equity and IP | A + F | DE min. tax $175/$400 + $50; counsel: quote | P0 |
| IP assignment from any agency or freelancer | Own the code and designs | A | Template | P0 |
| Trademark clearance; intent-to-use filing in 4 classes; then domains | Avoid rebranding | A + F | USPTO $1,400 (4 × $350) + counsel | P0 |
| No real child data before the consent flow is live; design work uses the UI mockups and synthetic content only | COPPA applies to any child data we collect | F | — | P0 |
| Screen AI and POD vendors on terms (training, retention, minors, DPA) | Terms can kill features | F | — | P0 |
| Data map and integral/separate-consent table | Basis for notices | F → A | — | P0 |
| Choose a VPC method or vendor | Core sign-up screen | F + A | Vendor quote | P0 |
| Talk to an insurance broker | Underwriting needs | F | See 2.10 | P1 |

### Phase 2 — Growth
| What | Why | Owner | Pri |
|---|---|---|---|
| Narration: separate opt-in, deletion, TTS vendor terms with no training or voice cloning | Voice is personal information | F + A | P0 for the feature |
| Remote co-authors: parent-only invites, ToS acceptance, consent to disclose to that person, no chat, activity log | COPPA, child safety | F + A | P0 for the feature |
| Live co-editing: moderation of adult contributions | Grooming risk | F | P1 |
| Public gallery: opt-in, personal information stripped, human review, no metrics, takedown | COPPA, design codes | F + A | P0 for the feature |
| Book credits, gifting, referrals: gift card and unclaimed-property review | CARD Act, state law | A | P0 for the feature |
| Subscriptions (if used): ROSCA and state auto-renewal laws | Consumer law | A + F | P0 for the feature |
| New AI features: re-check vendor terms and the California AI Transparency Act | State AI law | A | P1 |
| Copyright-registration guide for families | Value-add | A | P3 |

### Phase 3 — Schools, iPad, scale
| What | Why | Owner | Pri |
|---|---|---|---|
| School agreement, school privacy notice, FERPA terms, COPPA school-consent approach | FERPA, COPPA | A | P0 for the phase |
| State student-privacy map; data privacy agreements | SOPIPA-style laws | A + F | P0 for the phase |
| No ads, profiling or consumer upsell from school data | SOPIPA-style bans | F + A | P0 for the phase |
| Mandated-reporter protocol for teachers | State law | A + expert | P0 for the phase |
| VPAT and WCAG 2.1 AA | District procurement | F | P1 |
| iPad: Kids Category, age-range and consent APIs, state app store laws | Apple, TX/UT/LA | F + A | P1 |
| Fundraiser model: charitable sales rules | State law | A | P2 |
| International review (GDPR-K, UK Code, VAT); D&O; higher cyber limits | Scale | A + F | P2–P3 |

---

## 4. Documents to draft

| Document | Notes | Drafter |
|---|---|---|
| Privacy policy (with children's section) | COPPA contents, vendor categories, retention, state rights | A |
| Direct notice to parents | Data, uses, recipients, consent choices | A |
| Consent flow copy | Layered; one toggle per non-integral purpose, narration, gallery, co-authors | F + A |
| Kid-facing privacy explainer | Illustrated, ages 5–12 | F |
| Terms of Service, plus co-author terms | Parent contracts; content license; AUP; disputes | A |
| Content and community policy | Prohibited content, fan art, gallery | F + A |
| AI use policy / "How we use AI" | Features, vendors, no training, labels, AI levels | F + A |
| DMCA / copyright policy | Agent, notices, repeat infringers | A |
| Retention schedule; information security program | Required by COPPA | F + A |
| Child safety SOP | NCMEC, abuse disclosures, escalation | F + A + expert |
| DPA template and AI addendum | Section 2.8 clauses | A |
| Shipping, refund and reprint policy; credit and subscription terms | Mail Order Rule, gift card and auto-renewal laws | F + A |
| Influencer agreement | FTC disclosures | A |
| Teacher/school agreement and student-data addendum | FERPA, state laws | A |
| MVP beta terms (if we run a beta) | Families using pre-launch features | A |

---

## 5. Questions for the attorney

1. Are AI vendors with no training and no retention "integral" under COPPA, or should we get separate consent anyway?
2. Which VPC method suits us given disclosures to the printer and AI vendors? Does a second parent need their own VPC?
3. Is sharing with an invited grandparent or by private link a "disclosure"? How should consent be captured at that moment?
4. How much personal-information removal is enough before a child's book appears in the public gallery?
5. Which state design codes and privacy laws apply at our size? What is the status of the California AADC on remand, and what must we do for Vermont by January 1, 2027?
6. Is Story Coach outside SB 243? Are we a provider or a licensee under the California AI Transparency Act as amended?
7. How should the ToS handle a child's authorship, joint works with adults, and deletion requests from one co-author?
8. Is blocking fan art from print enough? Does Section 230 cover AI-modified content our tools produce?
9. What should the abuse-disclosure protocol be, including when the parent may be the risk, and which teacher duties apply in Phase 3?
10. Are book credits gift cards? What about arbitration and class waivers for a family product?
11. Which safe harbor fits us, at what cost? Which insurance exclusions matter?
12. How should school accounts be structured, given that COPPA's school-consent exception rests on guidance?
13. If we run an MVP beta with real families, what do the beta terms need beyond our standard COPPA consent?

**Uncertain or in litigation (recap):**
- California AADC (on remand); the Maryland and South Carolina challenges.
- Texas app store law (Supreme Court petitions); Utah and Louisiana delayed to 2027.
- California AI Transparency Act amendments.
- Federal kids' bills and Executive Order 14365.
- What "integral" means for AI processing.
- The pending Copyright Office fee changes.
- Auto-renewal, gift card and third-party vendor terms: not checked against current text for this draft.
