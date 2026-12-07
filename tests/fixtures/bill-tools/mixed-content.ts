/**
 * @fileoverview Verbatim excerpts of official bill XML (www.parl.ca, 2026-12-07) where an element
 * mixes direct text with a block child, or a page break splits two words.
 * @module tests/fixtures/bill-tools/mixed-content
 */

/**
 * Table rows whose cells hold text beside a `Provision`, and a `Text` holding a `PageBreak`:
 * - `c43ProvinceEn` / `c43ProvinceFr`: 45-1 C-43 first reading (`C-43_1`), Schedule 2.
 * - `c74RatesEn` / `c74RatesFr`: 42-1 C-74 first reading (`C-74_1`), Schedule 1 header row.
 * - `c30MinorEn`: 43-2 C-30 first reading (`C-30_1`), clause 305 table row; each slash follows a
 *   no-break space.
 * - `c21PageBreakEn`: 44-1 C-21 first reading (`C-21_1`), clause 37 subsection (5) text.
 */
export const mixedContent = {
  c43ProvinceEn:
    '<row topmarginspacing="2"><entry colsep="0" rowsep="0">Province of<Provision format-ref="indent-1-1" justification="left" language-align="no" list-item="no" topmarginspacing="0"><Text>or Territory</Text></Provision></entry><entry colsep="0" rowsep="0" /></row>',
  c43ProvinceFr:
    '<row topmarginspacing="2"><entry colsep="0" rowsep="0">Province de <Provision format-ref="indent-1-1" justification="left" language-align="no" list-item="no" topmarginspacing="0"><Text>ou Territoire</Text></Provision></entry><entry colsep="0" rowsep="0" /></row>',
  c74RatesEn:
    '<row topmarginspacing="0" valign="bottom"><entry colsep="0" rowsep="1">Rate of Pain and Suffering Compensation<Provision list-item="no" language-align="no" format-ref="indent-0-0" topmarginspacing="0"><Text>(%)</Text></Provision></entry><entry colname="col2" colsep="0" rowsep="1" valign="top">Extent of Disability<Provision list-item="no" language-align="no" format-ref="indent-0-0" topmarginspacing="0"><Text>(%)</Text></Provision></entry><entry align="right" colsep="0" valign="top">Monthly Amount<Provision list-item="no" language-align="no" format-ref="right-align" topmarginspacing="0"><Text>($)</Text></Provision></entry><entry align="right" colsep="0" rowsep="1" valign="top">Lump Sum Amount<Provision list-item="no" language-align="no" format-ref="right-align" topmarginspacing="0"><Text>($)</Text></Provision></entry></row>',
  c74RatesFr:
    '<row topmarginspacing="0" valign="bottom"><entry colsep="0" rowsep="1">Taux d’indemnité<Provision list-item="no" language-align="no" format-ref="indent-0-0" topmarginspacing="0"><Text>(%)</Text></Provision></entry><entry colname="col2" colsep="0" rowsep="1">Degré d’invalidité<Provision list-item="no" language-align="no" format-ref="indent-0-0" topmarginspacing="0"><Text>(%)</Text></Provision></entry><entry align="right" colsep="0">Taux mensuel<Provision list-item="no" language-align="no" format-ref="right-align" topmarginspacing="0"><Text>($)</Text></Provision></entry><entry align="right" colsep="0" rowsep="1">Somme forfaitaire<Provision list-item="no" language-align="no" format-ref="right-align" topmarginspacing="0"><Text>($)</Text></Provision></entry></row>',
  c30MinorEn:
    '<row topmarginspacing="2" valign="bottom"><entry colsep="0" rowsep="1"><Language xml:lang="en">minor</Language> /<Provision format-ref="indent-0-0" language-align="no" list-item="no" topmarginspacing="0"><Text><Language xml:lang="fr">mineure</Language></Text></Provision></entry><entry colsep="0" rowsep="1"><Language xml:lang="en">serious</Language> /<Provision format-ref="indent-0-0" language-align="no" list-item="no" topmarginspacing="0"><Text><Language xml:lang="fr">grave</Language></Text></Provision></entry><entry colsep="0" rowsep="1"><Language xml:lang="en">very serious</Language> /<Provision format-ref="indent-0-0" language-align="no" list-item="no" topmarginspacing="0"><Text><Language xml:lang="fr">très grave</Language></Text></Provision></entry><entry colsep="0" rowsep="1"><Language xml:lang="en">subsequent</Language> /<Provision format-ref="indent-0-0" language-align="no" list-item="no" topmarginspacing="0"><Text><Language xml:lang="fr">subséquente</Language></Text></Provision></entry></row>',
  c21PageBreakEn:
    '<Text>A notice given under subsection (1) in respect of a registration certificate for a prohibited firearm or a restricted firearm must specify a reasonable period during which the applicant for or holder of the registration<PageBreak />certificate may deliver to a peace officer or a firearms officer or a chief firearms officer or otherwise lawfully dispose of the firearm to which the registration certificate relates and during which sections 91, 92 and 94 of the <XRefExternal reference-type="act">Criminal Code</XRefExternal> do not apply to the applicant or holder <Ins>in relation to such a prohibited firearm or restricted firearm</Ins>.</Text>',
} as const;
