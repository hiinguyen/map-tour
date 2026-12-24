import { normalizeNameKey } from '../../lib/slugify.js';
import {
  buildChildSectionCode,
  createEmptyQualityReport,
  extractMediaRefsFromCell,
  extractWorksheetMerges,
  inferRoleAndSuggestedMediaType,
  isPhotoFlagX,
  loadWorksheetSafely,
  mapGroupLabel,
  mapSubsectionLabel,
  normalizeCellText,
  readMergedCell,
  type ParsedImportItem,
  type ParsedWorkbook,
  type ParseWorkbookOptions,
  type SurveyPromptUnansweredEntry,
} from './shared.js';

function detectProfileADataStartRow(
  worksheet: Parameters<typeof extractWorksheetMerges>[0],
  merges: ReturnType<typeof extractWorksheetMerges>,
): number {
  if (worksheet.rowCount === 0) return 1;

  const row1A = normalizeNameKey(readMergedCell(worksheet, merges, 1, 1).text ?? '');
  const row1D = normalizeNameKey(readMergedCell(worksheet, merges, 1, 4).text ?? '');
  const row1E = normalizeNameKey(readMergedCell(worksheet, merges, 1, 5).text ?? '');

  if (worksheet.rowCount >= 2) {
    const row2A = normalizeNameKey(readMergedCell(worksheet, merges, 2, 1).text ?? '');
    const row2D = normalizeNameKey(readMergedCell(worksheet, merges, 2, 4).text ?? '');
    const row2E = normalizeNameKey(readMergedCell(worksheet, merges, 2, 5).text ?? '');
    if (
      row2A.includes('hang muc') ||
      row2D === 'anh' ||
      row2E === 'anh'
    ) {
      return 3;
    }
  }

  if (row1A.includes('hang muc') || row1D === 'anh' || row1E === 'anh') {
    return 2;
  }

  // Default Profile A layout has row 1 example title + row 2 headers
  return 3;
}

export async function parseProfileA(
  buffer: Buffer,
  options: ParseWorkbookOptions,
): Promise<ParsedWorkbook> {
  const worksheet = await loadWorksheetSafely(buffer, options);
  const sheetName = worksheet.name.normalize('NFC');
  const merges = extractWorksheetMerges(worksheet);
  const qualityReport = createEmptyQualityReport();
  const items: ParsedImportItem[] = [];
  const topIssues: string[] = [];

  if (worksheet.rowCount === 0) {
    topIssues.push('empty_sheet');
    return { profile: 'A', sheetName, items, issues: topIssues, qualityReport };
  }

  const dataStartRow = detectProfileADataStartRow(worksheet, merges);
  let sortOrder = 0;

  const unknownGroupRegistry = new Map<string, string>();
  const emittedSections = new Set<string>();
  const usedSectionCodes = new Set<string>();
  const childSectionByKey = new Map<string, string>();
  const sectionsWithNarrative = new Set<string>();
  const sectionsWithAnswer = new Set<string>();
  const firstExternalKeyCell = new Map<string, string>();
  const emittedPrompts: SurveyPromptUnansweredEntry[] = [];

  let currentGroupLabel: string | null = null;
  let currentGroupCode: string | null = null;
  let currentGroupCover = false;

  for (let row = dataStartRow; row <= worksheet.rowCount; row += 1) {
    const cellA = readMergedCell(worksheet, merges, row, 1);
    const cellB = readMergedCell(worksheet, merges, row, 2);
    const cellC = readMergedCell(worksheet, merges, row, 3);
    const cellD = readMergedCell(worksheet, merges, row, 4);
    const cellE = readMergedCell(worksheet, merges, row, 5);
    const cellF = readMergedCell(worksheet, merges, row, 6);

    const textA = cellA.text !== null ? normalizeCellText(cellA.text) : '';
    const textB = cellB.text !== null ? normalizeCellText(cellB.text) : '';
    const textC = cellC.text !== null ? normalizeCellText(cellC.text) : '';
    const textD = cellD.text !== null ? normalizeCellText(cellD.text) : '';
    const hasRawE =
      (cellE.text !== null && cellE.text.trim().length > 0) ||
      (cellE.hyperlink !== null && cellE.hyperlink.trim().length > 0);
    const textF = cellF.text !== null ? normalizeCellText(cellF.text) : '';

    // Check if this row carries any meaningful cell (ignoring non-master repetitions of merged cells)
    const hasFreshA = textA.length > 0 && cellA.isMergeMaster;
    const hasFreshB = textB.length > 0 && cellB.isMergeMaster;
    const hasFreshC = textC.length > 0 && cellC.isMergeMaster;
    const hasFreshD = textD.length > 0 && cellD.isMergeMaster;
    const hasFreshE = hasRawE && cellE.isMergeMaster;
    const hasFreshF = textF.length > 0 && cellF.isMergeMaster;

    if (!hasFreshA && !hasFreshB && !hasFreshC && !hasFreshD && !hasFreshE && !hasFreshF) {
      continue;
    }

    qualityReport.rows += 1;

    // 1. Column A: Group (level-1 section), fill down from merges or blank cells
    if (textA.length > 0) {
      currentGroupLabel = textA;
      const mapped = mapGroupLabel(textA, unknownGroupRegistry);
      currentGroupCode = mapped.sectionCode;
      currentGroupCover = mapped.isCoverRole;

      if (!emittedSections.has(mapped.sectionCode)) {
        emittedSections.add(mapped.sectionCode);
        usedSectionCodes.add(mapped.sectionCode);
        const sectionIssues: string[] = [];
        if (mapped.isUnknown) {
          sectionIssues.push('unknown_group');
          qualityReport.unknownGroups.push({
            source_cell: cellA.address,
            source_row: row,
            label: textA,
            assigned_section_code: mapped.sectionCode,
          });
        }
        sortOrder += 1;
        items.push({
          item_kind: 'section',
          source_sheet: sheetName,
          source_cell: cellA.address,
          cell_address: cellA.address,
          source_row: cellA.row,
          source_column: cellA.column,
          group_label: currentGroupLabel,
          subsection_label: null,
          url_index: null,
          parsed: {
            section_code: mapped.sectionCode,
            parent_section_code: null,
            section_type: mapped.sectionType,
            title: textA,
          },
          mapping: {
            section_code: mapped.sectionCode,
            skip: false,
          },
          issues: sectionIssues,
          sort_order: sortOrder,
        });
        qualityReport.sections += 1;
      }
    }

    let activeSectionCode = currentGroupCode;
    let activeSubsectionLabel: string | null = null;

    // 2. Column B: Subsection (level-2 section) or horizontal merge spanning B..C (e.g. B7:C13)
    const bSpansIntoC = cellB.merge !== null && cellB.merge.left === 2 && cellB.merge.right >= 3;
    if (textB.length > 0) {
      const subMapped = mapSubsectionLabel(textB);
      if (bSpansIntoC && !subMapped.isKnown) {
        // Horizontal merge across B..C that is guidance/prompt text rather than a known subsection
        if (cellB.isMergeMaster) {
          sortOrder += 1;
          items.push({
            item_kind: 'survey_prompt',
            source_sheet: sheetName,
            source_cell: cellB.address,
            cell_address: cellB.address,
            source_row: cellB.row,
            source_column: cellB.column,
            group_label: currentGroupLabel,
            subsection_label: null,
            url_index: null,
            parsed: {
              section_code: activeSectionCode,
              prompt_text: textB,
            },
            mapping: {
              section_code: activeSectionCode,
              skip: false,
            },
            issues: [],
            sort_order: sortOrder,
          });
          emittedPrompts.push({
            source_cell: cellB.address,
            source_row: cellB.row,
            section_code: activeSectionCode,
            prompt_text: textB,
          });
        }
      } else if (currentGroupCode) {
        activeSubsectionLabel = textB;
        const subKey = `${currentGroupCode}::${normalizeNameKey(textB)}`;
        let childCode = childSectionByKey.get(subKey);
        if (!childCode) {
          childCode = buildChildSectionCode(currentGroupCode, subMapped.codeSuffix, usedSectionCodes);
          childSectionByKey.set(subKey, childCode);
          emittedSections.add(childCode);
          sortOrder += 1;
          items.push({
            item_kind: 'section',
            source_sheet: sheetName,
            source_cell: cellB.address,
            cell_address: cellB.address,
            source_row: cellB.row,
            source_column: cellB.column,
            group_label: currentGroupLabel,
            subsection_label: activeSubsectionLabel,
            url_index: null,
            parsed: {
              section_code: childCode,
              parent_section_code: currentGroupCode,
              section_type: subMapped.sectionType,
              title: textB,
              part_type: currentGroupCode === 'CTI' ? textB : null,
            },
            mapping: {
              section_code: childCode,
              skip: false,
            },
            issues: [],
            sort_order: sortOrder,
          });
          qualityReport.sections += 1;
        }
        activeSectionCode = childCode;
      }
    }

    // 3. Column C: Survey prompt ONLY — never narrative (MM-IMPORT-06)
    const cMergedFromLeft = cellC.merge !== null && cellC.merge.left < 3;
    if (!cMergedFromLeft && hasFreshC) {
      sortOrder += 1;
      items.push({
        item_kind: 'survey_prompt',
        source_sheet: sheetName,
        source_cell: cellC.address,
        cell_address: cellC.address,
        source_row: cellC.row,
        source_column: cellC.column,
        group_label: currentGroupLabel,
        subsection_label: activeSubsectionLabel,
        url_index: null,
        parsed: {
          section_code: activeSectionCode,
          prompt_text: textC,
        },
        mapping: {
          section_code: activeSectionCode,
          skip: false,
        },
        issues: [],
        sort_order: sortOrder,
      });
      emittedPrompts.push({
        source_cell: cellC.address,
        source_row: cellC.row,
        section_code: activeSectionCode,
        prompt_text: textC,
      });
    }

    // 4. Column D ('x' flag) & Column E (URLs / filenames / hyperlinks)
    const hasPhotoFlag = isPhotoFlagX(cellD.text);
    const captionCandidate =
      hasFreshF && (cellF.merge === null || cellF.merge.top === cellF.merge.bottom)
        ? textF
        : null;

    const mediaExtraction = hasFreshE
      ? extractMediaRefsFromCell(cellE.text, cellE.hyperlink, cellE.address)
      : { refs: [], invalidUrls: [], hyperlinkOnly: [] };

    for (const invalid of mediaExtraction.invalidUrls) {
      qualityReport.invalidUrls.push({
        source_cell: cellE.address,
        source_row: row,
        raw_value: invalid.raw_value,
        reason: invalid.reason,
      });
      sortOrder += 1;
      items.push({
        item_kind: 'issue',
        source_sheet: sheetName,
        source_cell: cellE.address,
        cell_address: cellE.address,
        source_row: row,
        source_column: 'E',
        group_label: currentGroupLabel,
        subsection_label: activeSubsectionLabel,
        url_index: null,
        parsed: {
          raw_value: invalid.raw_value,
          reason: invalid.reason,
          section_code: activeSectionCode,
        },
        mapping: {
          section_code: activeSectionCode,
          skip: true,
        },
        issues: ['invalid_url'],
        sort_order: sortOrder,
      });
    }

    for (const hlOnly of mediaExtraction.hyperlinkOnly) {
      qualityReport.hyperlinkOnly.push({
        source_cell: cellE.address,
        source_row: row,
        display_text: hlOnly.display_text,
        hyperlink: hlOnly.hyperlink,
      });
    }

    if (mediaExtraction.refs.length > 0) {
      const { role, suggestedMediaType, needsTypeConfirmation } = inferRoleAndSuggestedMediaType(
        captionCandidate,
        activeSectionCode,
        currentGroupCover,
      );

      for (const ref of mediaExtraction.refs) {
        const refIssues: string[] = [];
        let isDuplicate = false;

        if (ref.external_key !== null) {
          const firstCell = firstExternalKeyCell.get(ref.external_key);
          if (firstCell) {
            isDuplicate = true;
            qualityReport.duplicateRefs.push({
              source_cell: ref.source_cell,
              source_row: row,
              external_key: ref.external_key,
              first_source_cell: firstCell,
            });
          } else {
            firstExternalKeyCell.set(ref.external_key, ref.source_cell);
            qualityReport.distinctAssets += 1;
          }
        } else {
          // Filename-only ref (availability = 'missing')
          refIssues.push('media_missing');
          qualityReport.distinctAssets += 1;
          qualityReport.missingMedia.push({
            source_cell: ref.source_cell,
            source_row: row,
            section_code: activeSectionCode,
            reason: 'filename_only',
            raw_value: ref.external_ref,
            note: captionCandidate,
          });
        }

        if (needsTypeConfirmation) {
          refIssues.push('media_type_needs_confirmation');
        }

        sortOrder += 1;
        items.push({
          item_kind: 'media_ref',
          source_sheet: sheetName,
          source_cell: ref.source_cell,
          cell_address: ref.cell_address,
          source_row: row,
          source_column: 'E',
          group_label: currentGroupLabel,
          subsection_label: activeSubsectionLabel,
          url_index: ref.url_index,
          parsed: {
            external_ref: ref.external_ref,
            external_kind: ref.external_kind,
            external_key: ref.external_key,
            availability: ref.availability,
            link_origin: ref.link_origin,
            caption: captionCandidate,
            suggested_media_type: suggestedMediaType,
            duplicate_of_cell: isDuplicate ? firstExternalKeyCell.get(ref.external_key!) ?? null : null,
          },
          mapping: {
            section_code: activeSectionCode,
            role,
            skip: false,
          },
          issues: refIssues,
          sort_order: sortOrder,
        });
        qualityReport.mediaRefs += 1;
      }

      if (activeSectionCode) {
        sectionsWithAnswer.add(activeSectionCode);
        if (currentGroupCode) sectionsWithAnswer.add(currentGroupCode);
      }
    } else if (hasPhotoFlag) {
      // D='x' with no valid or filename ref in E => issue media_missing (T04), do NOT create asset
      const missingCell = hasFreshF ? cellF.address : cellD.address;
      qualityReport.missingMedia.push({
        source_cell: missingCell,
        source_row: row,
        section_code: activeSectionCode,
        reason: 'flag_without_ref',
        raw_value: null,
        note: captionCandidate,
      });
      sortOrder += 1;
      items.push({
        item_kind: 'issue',
        source_sheet: sheetName,
        source_cell: missingCell,
        cell_address: missingCell,
        source_row: row,
        source_column: hasFreshF ? 'F' : 'D',
        group_label: currentGroupLabel,
        subsection_label: activeSubsectionLabel,
        url_index: null,
        parsed: {
          section_code: activeSectionCode,
          caption: captionCandidate ?? 'chờ tư liệu',
          reason: 'flag_without_ref',
        },
        mapping: {
          section_code: activeSectionCode,
          skip: false,
        },
        issues: ['media_missing'],
        sort_order: sortOrder,
      });
    }

    // 5. Column F: Narrative (merged F3:F6, or unmerged F when not a flag-without-ref row and either no media or first F for section)
    if (hasFreshF) {
      const isMergedF = cellF.merge !== null && cellF.merge.bottom > cellF.merge.top;
      const isMissingFlagRow = hasPhotoFlag && mediaExtraction.refs.length === 0;
      const shouldEmitNarrative =
        isMergedF ||
        (!isMissingFlagRow && mediaExtraction.refs.length === 0) ||
        (!isMissingFlagRow && activeSectionCode !== null && !sectionsWithNarrative.has(activeSectionCode));

      if (shouldEmitNarrative) {
        if (activeSectionCode) {
          sectionsWithNarrative.add(activeSectionCode);
          sectionsWithAnswer.add(activeSectionCode);
          if (currentGroupCode) sectionsWithAnswer.add(currentGroupCode);
        }
        sortOrder += 1;
        items.push({
          item_kind: 'narrative',
          source_sheet: sheetName,
          source_cell: cellF.address,
          cell_address: cellF.address,
          source_row: cellF.row,
          source_column: cellF.column,
          group_label: currentGroupLabel,
          subsection_label: activeSubsectionLabel,
          url_index: null,
          parsed: {
            section_code: activeSectionCode,
            language: 'vi',
            original_text: textF,
          },
          mapping: {
            section_code: activeSectionCode,
            skip: false,
          },
          issues: [],
          sort_order: sortOrder,
        });
        qualityReport.narratives += 1;
      }
    }
  }

  for (const prompt of emittedPrompts) {
    if (!prompt.section_code || !sectionsWithAnswer.has(prompt.section_code)) {
      qualityReport.surveyPromptsUnanswered.push(prompt);
    }
  }

  if (qualityReport.rows === 0) {
    topIssues.push('empty_sheet');
  }

  return {
    profile: 'A',
    sheetName,
    items,
    issues: topIssues,
    qualityReport,
  };
}
