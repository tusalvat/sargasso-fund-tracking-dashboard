"""Turn an administrator (Opus) reporting pack into one dashboard 'admin' document.

Usage: python3 -I tools/import_opus.py <Opus files dir> <output json> [<source description>] [--launch-gross <amount>]

<Opus files dir> holds the administrator's files as sent. Three layouts are read:
- a monthly '... - Financials[ Rn].xlsx' (Balance Sheet sheet, required; the highest revision is used) and, if present,
  '... - Recon.xlsx';
- a '<NAV date> NAV Pack Workbook.xlsx' (Balance Sheet, General Ledger Details, Investor Account Summary), as the workbook
  or as the text a mail connector returns for it; a native workbook is preferred when both are in the folder. The NAV is
  the Balance Sheet total and the NAV date the 'NAV period';
- a '<NAV date> NAV Pack Positions Summary.xlsx' export, where the AUM is the NAV. It has no balance sheet, so
  prepaidLaunch is left out.
Writes {date, nav, kind, source, prepaidLaunch, detail, checks} for collection admin, doc id <date>.
With --launch-gross <amount>, prepaidLaunch is that amount at the unamortised rate of the prepaid organisation cost account.
The Investor Account Summary names investors: save the text without that sheet. When it is present only its Adjusted
Ending total is read, to check the NAV.
Nothing is written to the database here; the caller writes it and runs tools/check_admin.js against the Cantor-based NAV.
A NAV that cannot be found stops the run.
"""
import glob, json, os, re, sys
from datetime import datetime, date, timedelta
import openpyxl

MONTHS = {m: i for i, m in enumerate(['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august',
                                       'september', 'october', 'november', 'december'], 1)}
LAUNCH = re.compile(r'legal|launch|offering|bloomberg', re.I)


def num(v):
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return float(v)
    try:
        return float(str(v).replace(',', ''))
    except (TypeError, ValueError):
        return None


def pick(paths):
    def rev(p):
        m = re.search(r'\bR(\d+)\.xlsx$', p)
        return int(m.group(1)) if m else 0
    return sorted(paths, key=rev)[-1] if paths else None


def balance_sheet(path):
    ws = openpyxl.load_workbook(path, data_only=True, read_only=True)['Balance Sheet']
    asof, nav, cat, detail = None, None, '', []
    for r in ws.iter_rows(values_only=True):
        cells = list(r)
        text = ' '.join(str(c) for c in cells if isinstance(c, str))
        m = re.search(r'as of (\w+) (\d{1,2}), (\d{4})', text)
        if m and not asof and m.group(1).lower() in MONTHS:
            asof = date(int(m.group(3)), MONTHS[m.group(1).lower()], int(m.group(2)))
            continue
        nums = [num(c) for c in cells if num(c) is not None and not isinstance(c, (datetime, date))]
        first = str(cells[0] or '').strip() if cells else ''
        if first == 'Net Asset Value' and nums:
            nav = nums[-1]
            continue
        if len(cells) > 1 and isinstance(cells[1], str) and cells[1].strip() and not nums:
            cat = cells[1].strip()
        if len(cells) > 2 and isinstance(cells[2], str) and cells[2].strip() and nums:
            detail.append([cat, cells[2].strip(), round(nums[-1], 2)])
    return asof, nav, detail


def recon_checks(path):
    out = []
    wb = openpyxl.load_workbook(path, data_only=True, read_only=True)
    for ws in wb.worksheets:
        if not ws.title.lower().startswith('cantor'):
            continue
        hdr = None
        for r in ws.iter_rows(values_only=True):
            cells = list(r)
            for i, c in enumerate(cells[:-1]):
                if c in ('Opus GAV', 'Broker GAV', 'MV Breaks:') and num(cells[i + 1]) is not None:
                    out.append('%s %s: %s' % (ws.title, c.rstrip(':'), '{:,.2f}'.format(num(cells[i + 1]))))
            if 'Symbol Code' in cells:
                hdr = cells
                continue
            if not hdr or str(cells[0] or '') in ('', 'CASH', 'Grand Total'):
                continue
            row = dict(zip(hdr, cells))
            # Opus's price against the broker's: the first 'Local Price' column after 'Quantity' is the broker's
            iq = [i for i, h in enumerate(hdr) if h == 'Local Price']
            po, pb = num(row.get('Price ')) or num(row.get('Price')), num(cells[iq[0]]) if iq else None
            if po and pb and abs(po / pb - 1) > 0.05:
                out.append('%s: Opus prices %s %s (%s) at %s against the broker\'s %s' % (
                    ws.title, row.get('Long Short'), row.get('Symbol Code'), row.get('SEDOL') or row.get('ISIN'), po, pb))
    return out


def nav_pack_lines(path):
    if path.endswith('.xlsx'):
        wb = openpyxl.load_workbook(path, data_only=True, read_only=True)
        out = []
        for ws in wb.worksheets:
            out.append('=== Sheet: %s ===' % ws.title)
            for r in ws.iter_rows(values_only=True):
                out.append('\t'.join('' if c is None else (c.strftime('%Y-%m-%d') if isinstance(c, (datetime, date)) else str(c)) for c in r))
        return out
    with open(path, encoding='utf-8') as f:
        return f.read().splitlines()


def money(v):
    return ('-$' if v < 0 else '$') + '{:,.2f}'.format(abs(v))


def nav_pack_workbook(lines, path, source, launch_gross):
    sheet, rows, period, gl, inv, hdr = '', [], None, [], None, None
    for l in lines:
        m = re.match(r'=== Sheet: (.*) ===$', l.strip())
        if m:
            sheet, hdr = m.group(1).strip(), None
            continue
        cells = [c.strip() for c in l.split('\t')]
        if sheet == 'NAV Pack' and cells[0] == 'NAV period' and len(cells) > 1:
            period = cells[1]
        elif sheet == 'Balance Sheet' and len(cells) >= 6 and re.match(r'[12] - ', cells[0]) and num(cells[5]) is not None:
            rows.append([cells[1], cells[2], num(cells[5])])
        elif sheet == 'General Ledger Details' and len(cells) >= 7 and cells[2].startswith('Organizational Expenses Amortized') and num(cells[6]) is not None:
            gl.append([cells[5], num(cells[6])])
        elif sheet == 'Investor Account Summary':
            if 'Adjusted Ending' in cells:
                hdr, inv = cells.index('Adjusted Ending'), 0.0
            elif hdr is not None and len(cells) > hdr and num(cells[hdr]) is not None:
                inv += num(cells[hdr])
    m = re.match(r'(\d{4}-\d{2}-\d{2})', os.path.basename(path))
    asof = m.group(1) if m else None
    if period:
        p = datetime.strptime(period, '%Y-%m-%d' if re.match(r'\d{4}-', period) else '%m/%d/%Y').date().isoformat()
        if asof and asof != p:
            sys.exit('NAV period %s does not match the file date %s in %s' % (p, asof, os.path.basename(path)))
        asof = p
    if not asof or not rows:
        sys.exit('Could not read the NAV period or the Balance Sheet from ' + os.path.basename(path))
    nav = round(sum(r[2] for r in rows), 2)
    d = date.fromisoformat(asof)
    doc = {
        'date': asof, 'nav': nav,
        'kind': 'month end' if (d + timedelta(days=1)).day == 1 else 'daily',
        'source': source or 'Opus NAV Pack Workbook: ' + os.path.basename(path),
        'detail': [[r[1], round(r[2], 2)] for r in rows],
        'checks': [],
    }
    if inv is not None and abs(inv - nav) > 0.01:
        doc['checks'].append('Investor capital totals %s against the balance sheet NAV of %s' % (money(inv), money(nav)))
    prepaid = [r for r in rows if r[0].lower().startswith('prepaid')]
    gross = sum(r[2] for r in prepaid if not re.search(r'amorti[sz]ed', r[1], re.I))
    net = sum(r[2] for r in prepaid)
    if gross > 0 and launch_gross:
        doc['prepaidLaunch'] = round(launch_gross * net / gross, 2)
        doc['checks'].append('Prepaid organisation costs %s less %s amortised (%.2f%%); the launch legal costs of %s at the same rate leave %s not yet amortised' % (
            money(gross), money(gross - net), (gross - net) / gross * 100, money(launch_gross), money(doc['prepaidLaunch'])))
    elif gross > 0:
        doc['checks'].append('Prepaid organisation costs %s, %s after amortisation; launch share not computed (run with --launch-gross)' % (money(gross), money(net)))
    if gl:
        doc['checks'].append('Organisation cost amortisation this period: ' + '; '.join('%s %s' % (g[0], money(g[1])) for g in gl))
    return doc


def nav_pack(path, source):
    lines, sheet, vals, ends = nav_pack_lines(path), '', {}, []
    for i, l in enumerate(lines):
        m = re.match(r'=== Sheet: (.*) ===$', l.strip())
        if m:
            sheet = m.group(1).strip()
            continue
        cells = l.split('\t')
        if sheet == 'Dashboard' and cells[0].strip() in ('PNL', 'MARKET VALUE', 'AUM') and i + 1 < len(lines):
            v = num(lines[i + 1].split('\t')[0].strip())
            if v is not None:
                vals[cells[0].strip()] = v
        if sheet == 'PNL by Category' and re.match(r'\d{4}-\d{2}-\d{2}$', cells[1].strip() if len(cells) > 1 else ''):
            ends.append(cells[1].strip())
    m = re.match(r'(\d{4}-\d{2}-\d{2})', os.path.basename(path))
    asof = m.group(1) if m else (max(ends) if ends else None)
    if not asof or 'AUM' not in vals:
        sys.exit('Could not read the NAV date or the AUM from ' + os.path.basename(path))
    d = date.fromisoformat(asof)
    return {
        'date': asof, 'nav': round(vals['AUM'], 2),
        'kind': 'month end' if (d + timedelta(days=1)).day == 1 else 'daily',
        'source': source or 'Opus Digital NAV Pack export: ' + os.path.basename(path),
        'detail': [['AUM', round(vals['AUM'], 2)]] + [[lab, round(vals[k], 2)] for k, lab in (('MARKET VALUE', 'Market value'), ('PNL', 'Period PnL')) if k in vals],
        'checks': ['Digital NAV Pack export: no balance sheet, so the prepaid launch cost balance is not shown'],
    }


def main():
    args, launch_gross = sys.argv[1:], None
    if '--launch-gross' in args:
        i = args.index('--launch-gross')
        launch_gross = num(args[i + 1])
        del args[i:i + 2]
    src, out = args[0], args[1]
    source = args[2] if len(args) > 2 else None
    fin = pick(glob.glob(os.path.join(src, '*Financials*.xlsx')))
    if not fin:
        pack = sorted(glob.glob(os.path.join(src, '*')), key=lambda p: (p.endswith('.xlsx'), p))
        pack = [p for p in pack if re.search(r'nav[ _]pack', os.path.basename(p), re.I)]
        if not pack:
            sys.exit('No Financials workbook or NAV Pack export in ' + src)
        lines = nav_pack_lines(pack[-1])
        if any(l.strip() == '=== Sheet: Balance Sheet ===' for l in lines):
            doc = nav_pack_workbook(lines, pack[-1], source, launch_gross)
        else:
            doc = nav_pack(pack[-1], source)
        with open(out, 'w') as f:
            json.dump(doc, f, indent=1)
        print(json.dumps({k: doc[k] for k in ('date', 'nav', 'kind', 'prepaidLaunch', 'checks') if k in doc}, indent=1))
        return
    asof, nav, detail = balance_sheet(fin)
    if asof is None or nav is None:
        sys.exit('Could not read the NAV date or the Net Asset Value from ' + os.path.basename(fin))
    prepaid = [d for d in detail if d[0].lower().startswith('prepaid')]
    doc = {
        'date': asof.isoformat(), 'nav': round(nav, 2),
        'kind': 'month end' if (asof + timedelta(days=1)).day == 1 else 'daily',
        'source': source or 'Opus reporting pack: ' + os.path.basename(fin),
        'prepaidLaunch': round(sum(d[2] for d in prepaid if LAUNCH.search(d[1])), 2),
        'detail': [[d[1], d[2]] for d in detail],
        'checks': [],
    }
    org = [d for d in prepaid if not LAUNCH.search(d[1])]
    if org:
        doc['checks'].append('Prepaid assets not counted as launch costs: ' + '; '.join('%s %s' % (d[1], '{:,.2f}'.format(d[2])) for d in org))
    rec = glob.glob(os.path.join(src, '*Recon*.xlsx'))
    if rec:
        doc['checks'] += recon_checks(rec[0])
    with open(out, 'w') as f:
        json.dump(doc, f, indent=1)
    print(json.dumps({k: doc[k] for k in ('date', 'nav', 'kind', 'prepaidLaunch', 'checks')}, indent=1))


if __name__ == '__main__':
    main()
