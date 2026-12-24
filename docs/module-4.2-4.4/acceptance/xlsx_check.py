# Second, independent XLSX reader (openpyxl) — compatibility check for generated workbooks.
import sys, openpyxl
for p in sys.argv[1:]:
    wb = openpyxl.load_workbook(p)  # raises on malformed OOXML
    out = [p.split('/')[-1], 'sheets=' + '|'.join(wb.sheetnames)]
    for ws in wb.worksheets:
        dv = len(ws.data_validations.dataValidation) if ws.data_validations else 0
        widths = [round(d.width or 0) for d in list(ws.column_dimensions.values())[:4]]
        out.append(f"[{ws.title}: {ws.max_row}x{ws.max_column} dv={dv} freeze={ws.freeze_panes} filter={ws.auto_filter.ref} w={widths}]")
        for row in ws.iter_rows():
            for c in row:
                if isinstance(c.value, str) and c.value.startswith('=') and c.data_type == 'f':
                    out.append(f"FORMULA {ws.title}!{c.coordinate}")
    print(' '.join(out))
