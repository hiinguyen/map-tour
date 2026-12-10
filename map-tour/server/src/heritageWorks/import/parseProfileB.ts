import { normalizeNameKey } from '../../lib/slugify.js';
import {
  createEmptyQualityReport,
  extractMediaRefsFromCell,
  extractWorksheetMerges,
  inferRoleAndSuggestedMediaType,
  loadWorksheetSafely,
  mapGroupLabel,
  normalizeCellText,
  readMergedCell,
  type ParsedImportItem,
  type ParsedWorkbook,
  type ParseWorkbookOptions,
} from './shared.js';

function detectProfileBDataStartRow(
  worksheet: Parameters<typeof extractWorksheetMerges>[0],
  merges: ReturnType<typeof extractWorksheetMerges>,
): number {
  if (worksheet.rowCount === 0) return 1;
  const row1A = normalizeNameKey(readMergedCell(worksheet, merges, 1, 1).text ?? '');
  const row1B = normalizeNameKey(readMergedCell(worksheet, merges, 1, 2).text ?? '');
  const row1C = normalizeNameKey(readMergedCell(worksheet, merges, 1, 3).text ?? '');
  if (row1A.includes('hang muc') || row1B === 'anh' || row1C.includes('mo ta')) {
    return 2;
  }
  return 2;
}

export async function parseProfileB(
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
    return { profile: 'B', sheetName, items, issues: topIssues, qualityReport };
  }

  const dataStartRow = detectProfileBDataStartRow(worksheet, merges);
  let sortOrder = 0;

  const unknownGroupRegistry = new Map<string, string>();
  const emittedSections = new Set<string>();
  const narrativeSeenForLabel = new Set<string>();
  const firstExternalKeyCell = new Map<string, string>();

  let currentLabel: string | null = null;
  let currentLabelKey: string | null = null;
  let currentSectionCode: string | null = null;
  let currentIsCover = false;

  for (let row = dataStartRow; row <= worksheet.rowCount; row += 1) {
    const cellA = readMergedCell(worksheet, merges, row, 1);
    const cellB = readMergedCell(worksheet, merges, row, 2);
    const cellC = readMergedCell(worksheet, merges, row, 3);

    const textA = cellA.text !== null ? normalizeCellText(cellA.text) : '';
    const hasRawB =
      (cellB.text !== null && cellB.text.trim().length > 0) ||
      (cellB.hyperlink !== null && cellB.hyperlink.trim().length > 0);
    const textC = cellC.text !== null ? normalizeCellText(cellC.text) : '';

    const hasFreshA = textA.length > 0 && cellA.isMergeMaster;
    const hasFreshB = hasRawB && cellB.isMergeMaster;
    const hasFreshC = textC.length > 0 && cellC.isMergeMaster;

    if (!hasFreshA && !hasFreshB && !hasFreshC) {
      continue;
    }

    qualityReport.rows += 1;

    // Empty row: label in A with neither image (B) nor description (C), e.g. "Niên đại"
    if (hasFreshA && !hasFreshB && !hasFreshC) {
      sortOrder += 1;
      items.push({
        item_kind: 'issue',
        source_sheet: sheetName,
        source_cell: cellA.address,
        cell_address: cellA.address,
        source_row: row,
        source_column: 'A',
        group_label: textA,
        subsection_label: null,
        url_index: null,
        parsed: {
          label: textA,
          reason: 'empty_row',
        },
        mapping: {
          section_code: currentSectionCode,
          skip: true,
        },
        issues: ['empty_row'],
        sort_order: sortOrder,
      });
      continue;
    }

    // 1. Column A: Group label (inherits previous label when blank)
    if (textA.length > 0) {
      currentLabel = textA;
      currentLabelKey = normalizeNameKey(textA);
      const mapped = mapGroupLabel(textA, unknownGroupRegistry);
      currentSectionCode = mapped.sectionCode;
      currentIsCover = mapped.isCoverRole;

      if (!emittedSections.has(mapped.sectionCode)) {
        emittedSections.add(mapped.sectionCode);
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
          group_label: currentLabel,
          subsection_label: null,
          url_index: null,
          parsed: {
            section_code: mapped.sectionCode,
            parent_section_code: null,
            section_type: mapped.sectionType,
            title: mapped.isCoverRole ? 'Giới thiệu chung' : textA,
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

    // Decide whether Column C is a narrative (first description of a non-cover label) or a caption
    const isNarrativeRow =
      hasFreshC &&
      !currentIsCover &&
      currentLabelKey !== null &&
      !narrativeSeenForLabel.has(currentLabelKey);

    const captionForMedia = hasFreshC && !isNarrativeRow ? textC : null;

    // 2. Column B: Media refs
    const mediaExtraction = hasFreshB
      ? extractMediaRefsFromCell(cellB.text, cellB.hyperlink, cellB.address)
      : { refs: [], invalidUrls: [], hyperlinkOnly: [] };

    for (const invalid of mediaExtraction.invalidUrls) {
      qualityReport.invalidUrls.push({
        source_cell: cellB.address,
        source_row: row,
        raw_value: invalid.raw_value,
        reason: invalid.reason,
      });
      sortOrder += 1;
      items.push({
        item_kind: 'issue',
        source_sheet: sheetName,
        source_cell: cellB.address,
        cell_address: cellB.address,
        source_row: row,
        source_column: 'B',
        group_label: currentLabel,
        subsection_label: null,
        url_index: null,
        parsed: {
          raw_value: invalid.raw_value,
          reason: invalid.reason,
          section_code: currentSectionCode,
        },
        mapping: {
          section_code: currentSectionCode,
          skip: true,
        },
        issues: ['invalid_url'],
        sort_order: sortOrder,
      });
    }

    for (const hlOnly of mediaExtraction.hyperlinkOnly) {
      qualityReport.hyperlinkOnly.push({
        source_cell: cellB.address,
        source_row: row,
        display_text: hlOnly.display_text,
        hyperlink: hlOnly.hyperlink,
      });
    }

    if (mediaExtraction.refs.length > 0) {
      const { role, suggestedMediaType, needsTypeConfirmation } = inferRoleAndSuggestedMediaType(
        hasFreshC ? textC : null,
        currentSectionCode,
        currentIsCover,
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
          refIssues.push('media_missing');
          qualityReport.distinctAssets += 1;
          qualityReport.missingMedia.push({
            source_cell: ref.source_cell,
            source_row: row,
            section_code: currentSectionCode,
            reason: 'filename_only',
            raw_value: ref.external_ref,
            note: captionForMedia,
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
          source_column: 'B',
          group_label: currentLabel,
          subsection_label: null,
          url_index: ref.url_index,
          parsed: {
            external_ref: ref.external_ref,
            external_kind: ref.external_kind,
            external_key: ref.external_key,
            availability: ref.availability,
            link_origin: ref.link_origin,
            caption: captionForMedia,
            suggested_media_type: suggestedMediaType,
            duplicate_of_cell: isDuplicate ? firstExternalKeyCell.get(ref.external_key!) ?? null : null,
          },
          mapping: {
            section_code: currentSectionCode,
            role,
            skip: false,
          },
          issues: refIssues,
          sort_order: sortOrder,
        });
        qualityReport.mediaRefs += 1;
      }
    }

    // 3. Column C: First description of label => narrative; subsequent descriptions => captions on media_ref above
    if (isNarrativeRow && currentLabelKey !== null) {
      narrativeSeenForLabel.add(currentLabelKey);
      sortOrder += 1;
      items.push({
        item_kind: 'narrative',
        source_sheet: sheetName,
        source_cell: cellC.address,
        cell_address: cellC.address,
        source_row: cellC.row,
        source_column: cellC.column,
        group_label: currentLabel,
        subsection_label: null,
        url_index: null,
        parsed: {
          section_code: currentSectionCode,
          language: 'vi',
          original_text: textC,
        },
        mapping: {
          section_code: currentSectionCode,
          skip: false,
        },
        issues: [],
        sort_order: sortOrder,
      });
      qualityReport.narratives += 1;
    }
  }

  if (qualityReport.rows === 0) {
    topIssues.push('empty_sheet');
  }

  return {
    profile: 'B',
    sheetName,
    items,
    issues: topIssues,
    qualityReport,
  };
}
