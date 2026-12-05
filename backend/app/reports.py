import csv
import io
from datetime import datetime
from pathlib import Path

from reportlab.graphics.charts.barcharts import VerticalBarChart
from reportlab.graphics.shapes import Drawing
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle, Image as RLImage, KeepTogether

from . import analysis as an

GREEN = colors.HexColor("#14532d")
COLS = ["id", "place", "centre_lat", "centre_lon", "before_date", "after_date", "forest_area_ha", "loss_ha", "loss_pct_of_forest", "severity",
        "uncertain_ha", "fire_ha", "mean_ndvi_before", "mean_ndvi_after", "valid_pixel_pct", "method", "data_source"]
LEVEL_COLOR = {"None": "#15803d", "Low": "#15803d", "Moderate": "#a16207", "High": "#c2410c", "Severe": "#b91c1c"}


def esc(t):
    return str(t if t is not None else "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def analyses_csv(rows, sev) -> bytes:
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(COLS)
    f = lambda v, n=3: "" if v is None else round(v, n)
    for r in rows:
        b = r.bbox
        w.writerow([r.id, r.place_name, round((b[1] + b[3]) / 2, 5), round((b[0] + b[2]) / 2, 5), r.before_date, r.after_date, f(r.forest_area_ha, 2),
                    f(r.loss_ha, 2), f(r.loss_pct_of_forest, 2), an.severity(r.loss_ha, sev) if r.loss_ha > 0 else "NONE", f(r.uncertain_ha, 2), f(r.fire_ha, 2),
                    f(r.mean_ndvi_before), f(r.mean_ndvi_after), f(r.valid_pixel_pct, 1), r.method, "DEMO-SYNTHETIC" if r.is_demo else "Sentinel-2 L2A"])
    return buf.getvalue().encode("utf-8-sig")


def _table(data, widths, header=True, font=9):
    t = Table(data, colWidths=widths, repeatRows=1 if header else 0)
    st = [("GRID", (0, 0), (-1, -1), 0.4, colors.grey), ("FONTSIZE", (0, 0), (-1, -1), font), ("VALIGN", (0, 0), (-1, -1), "TOP"),
          ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.whitesmoke, colors.white])]
    if header:
        st += [("BACKGROUND", (0, 0), (-1, 0), GREEN), ("TEXTCOLOR", (0, 0), (-1, 0), colors.white)]
    t.setStyle(TableStyle(st))
    return t


def _footer(title):
    def draw(canvas, doc):
        canvas.saveState()
        canvas.setFont("Helvetica", 8)
        canvas.setFillColor(colors.grey)
        canvas.drawString(16 * mm, 9 * mm, f"ForestWatch AI - {title}")
        canvas.drawRightString(A4[0] - 16 * mm, 9 * mm, f"Page {doc.page}  |  generated {datetime.utcnow():%Y-%m-%d %H:%M} UTC")
        canvas.restoreState()
    return draw


def _doc(buf, title):
    return SimpleDocTemplate(buf, pagesize=A4, leftMargin=16 * mm, rightMargin=16 * mm, topMargin=16 * mm, bottomMargin=16 * mm, title=title)


def analysis_pdf(r, image_path, ins=None) -> bytes:  # image_path: picture bytes or a file path
    buf = io.BytesIO()
    doc = _doc(buf, f"ForestWatch analysis {r.id}")
    ss = getSampleStyleSheet()
    small = ss["BodyText"].clone("small", fontSize=8.5, leading=11)
    el = [Paragraph("ForestWatch AI - Forest change report", ss["Title"]),
          Paragraph(f"Analysis #{r.id} &nbsp;|&nbsp; {esc(r.place_name)} &nbsp;|&nbsp; created {r.created_at:%Y-%m-%d %H:%M} UTC", ss["Normal"])]
    if r.is_demo:
        el += [Spacer(1, 4), Paragraph("<b><font color='#b91c1c'>DEMO DATA - synthetic imagery, not a real place.</font></b>", ss["Normal"])]
    el.append(Spacer(1, 8))
    if ins:
        lvl = ins["risk"]["level"]
        el += [Paragraph(f"<b>{esc(ins['headline'])}</b>", ss["BodyText"]),
               Paragraph(f"Risk: <b><font color='{LEVEL_COLOR.get(lvl, '#000000')}'>{lvl}</font></b> &nbsp;|&nbsp; Input reliability: <b>{ins['reliability']['level']}</b> "
                         f"(heuristic) &nbsp;|&nbsp; {esc(ins['risk']['basis'])}", small), Spacer(1, 6)]
    n = lambda v, d=2: "n/a" if v is None else f"{v:.{d}f}"
    data = [["Measure", "Value"],
            ["Older image / recent image", f"{r.before_date} / {r.after_date}"],
            ["Forest area in older image (ha)", n(r.forest_area_ha, 1)],
            ["Suspected forest loss (ha)", n(r.loss_ha, 1)],
            ["Loss as % of forest", n(r.loss_pct_of_forest) + " %"],
            ["Uncertain change (ha)", n(r.uncertain_ha, 1)],
            ["Probable fire scar (ha)", n(r.fire_ha, 1)],
            ["Mean forest NDVI before / after", f"{n(r.mean_ndvi_before)} / {n(r.mean_ndvi_after)}"],
            ["Usable pixels", n(r.valid_pixel_pct, 1) + " %"],
            ["Method", r.method + " (rule-based, no trained model)"]]
    el += [_table(data, [75 * mm, 100 * mm]), Spacer(1, 10)]
    image = io.BytesIO(image_path) if isinstance(image_path, (bytes, bytearray)) else (image_path if image_path and Path(image_path).exists() else None)
    if image:
        el += [RLImage(image, width=175 * mm, height=175 * mm * 0.5, kind="proportional"),
               Paragraph("Left: older image. Right: recent image with overlay (red = suspected loss, yellow = uncertain, orange = probable fire, green = stable forest).", ss["Italic"]),
               Spacer(1, 8)]
    if ins and ins["hotspots"]:
        rows = [["#", "Area (ha)", "Share of loss", "Latitude", "Longitude", "Shape"]] + [
            [h["rank"], f"{h['ha']:.1f}", f"{h['share_pct']:.0f}%", f"{h['lat']:.5f}", f"{h['lon']:.5f}", Paragraph(esc(h["shape"]), small)] for h in ins["hotspots"]]
        el += [KeepTogether([Paragraph("Hotspots (largest loss patches)", ss["Heading3"]), _table(rows, [8 * mm, 22 * mm, 24 * mm, 26 * mm, 26 * mm, 69 * mm], font=8.5)]), Spacer(1, 8)]
    if ins:
        el.append(Paragraph("Findings", ss["Heading3"]))
        el += [Paragraph("&bull; " + esc(f["text"]), small) for f in ins["findings"]]
        if ins["recommendations"]:
            el += [Spacer(1, 6), Paragraph("Suggested next steps", ss["Heading3"])]
            el += [Paragraph("&bull; " + esc(t), small) for t in ins["recommendations"]]
    else:
        el.append(Paragraph("Analysis summary", ss["Heading3"]))
        el += [Paragraph(esc(line), ss["BodyText"]) for line in (r.report_text or "").split("\n")]
    el += [Spacer(1, 8), Paragraph("Results are suspected change from a rule-based method (NDVI/NBR with cloud masking). Confirm hotspots with high-resolution imagery or field data before acting.", small)]
    doc.build(el, onFirstPage=_footer("Forest change report"), onLaterPages=_footer("Forest change report"))
    return buf.getvalue()


def summary_pdf(k, monthly, by_area, severity, log, filters_text) -> bytes:
    """Portfolio report. k: KPI dict from the analytics summary; the rest are the summary's own lists."""
    buf = io.BytesIO()
    doc = _doc(buf, "ForestWatch summary report")
    ss = getSampleStyleSheet()
    small = ss["BodyText"].clone("small", fontSize=8.5, leading=11)
    f1 = lambda v: f"{v:,.1f}"
    el = [Paragraph("ForestWatch AI - Summary report", ss["Title"]), Paragraph(esc(filters_text), small), Spacer(1, 8)]
    kp = [["Indicator", "Value"],
          ["Analyses included", f"{k['analyses']} ({k['demo_count']} demo)"],
          ["Suspected forest loss (ha)", f1(k["loss_ha"])],
          ["Uncertain change (ha)", f1(k["uncertain_ha"])],
          ["Probable fire scar (ha)", f1(k["fire_ha"])],
          ["Forest analysed (ha)", f1(k["forest_ha"])],
          ["Average loss as % of forest", "n/a" if k["loss_pct"] is None else f"{k['loss_pct']:.2f} %"],
          ["Open alerts / total alerts", f"{k['alerts_open']} / {k['alerts_total']}"]]
    el += [_table(kp, [90 * mm, 85 * mm]), Spacer(1, 10)]
    if monthly:
        d = Drawing(175 * mm, 60 * mm)
        ch = VerticalBarChart()
        ch.x, ch.y, ch.width, ch.height = 14 * mm, 10 * mm, 155 * mm, 45 * mm
        ch.data = [[m["loss_ha"] for m in monthly[-18:]]]
        ch.categoryAxis.categoryNames = [m["month"] for m in monthly[-18:]]
        ch.categoryAxis.labels.fontSize = 6
        ch.categoryAxis.labels.angle = 45
        ch.categoryAxis.labels.boxAnchor = "ne"
        ch.valueAxis.labels.fontSize = 7
        ch.valueAxis.valueMin = 0
        ch.bars[0].fillColor = colors.HexColor("#16a34a")
        d.add(ch)
        el += [Paragraph("Suspected forest loss by month (ha)", ss["Heading3"]), d, Spacer(1, 6)]
    if by_area:
        rows = [["Area", "Analyses", "Loss (ha)", "Loss %", "Fire (ha)", "Uncertain (ha)"]] + [
            [Paragraph(esc(a["area"]), small), a["analyses"], f1(a["loss_ha"]), f"{a['loss_pct']:.2f}", f1(a["fire_ha"]), f1(a["uncertain_ha"])] for a in by_area]
        el += [KeepTogether([Paragraph("Most affected areas", ss["Heading3"]), _table(rows, [66 * mm, 20 * mm, 24 * mm, 20 * mm, 22 * mm, 23 * mm], font=8.5)]), Spacer(1, 8)]
    if severity:
        rows = [["Severity", "Alerts"]] + [[s["severity"], s["count"]] for s in severity]
        el += [KeepTogether([Paragraph("Alerts by severity", ss["Heading3"]), _table(rows, [40 * mm, 30 * mm])]), Spacer(1, 8)]
    if log:
        rows = [["#", "Place", "Dates", "Loss (ha)", "Loss %", "Data"]] + [
            [x["id"], Paragraph(esc(x["place"]), small), f"{x['before_date']} to {x['after_date']}", f1(x["loss_ha"]), f"{x['loss_pct']:.2f}", "Demo" if x["is_demo"] else "Sentinel-2"] for x in log[:40]]
        el += [Paragraph("Analysis log" + (" (latest 40)" if len(log) > 40 else ""), ss["Heading3"]), _table(rows, [12 * mm, 58 * mm, 46 * mm, 22 * mm, 16 * mm, 21 * mm], font=8)]
    el += [Spacer(1, 8), Paragraph("Totals add the suspected loss measured in each included analysis. When 'count each area once' is on, only the latest analysis per area is used so overlapping runs are not double counted. "
                                   "Figures are suspected change from a rule-based method and need verification.", small)]
    doc.build(el, onFirstPage=_footer("Summary report"), onLaterPages=_footer("Summary report"))
    return buf.getvalue()
