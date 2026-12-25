package ph.edu.ici.documents;

import java.awt.Color;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import org.apache.pdfbox.pdmodel.PDDocument;
import org.apache.pdfbox.pdmodel.PDPage;
import org.apache.pdfbox.pdmodel.PDPageContentStream;
import org.apache.pdfbox.pdmodel.common.PDRectangle;
import org.apache.pdfbox.pdmodel.font.PDFont;
import org.apache.pdfbox.pdmodel.font.PDType0Font;
import org.apache.pdfbox.pdmodel.graphics.image.PDImageXObject;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;
import ph.edu.ici.branding.PdfBranding;

final class OfficialDocumentPdf {
    record Table(String heading, List<String> notes, List<String> columns, List<Float> widths, List<List<String>> rows) {}

    private static final float LEFT = 36;
    private static final float WIDTH = PDRectangle.A4.getWidth() - 2 * LEFT;
    private static final float TOP = PDRectangle.A4.getHeight();
    private static final float BOTTOM = 52;
    private static final float LINE = 11;
    private static final float SIZE = 9;
    // Colours from the ICI Brand Manual, page 13. White text needs the darkest turquoise.
    private static final Color TURQUOISE = new Color(0x01787E);
    private static final Color INK = new Color(0x383737);
    private static final Color HEADER_FILL = new Color(0xE1F3F5);
    private static final Color GRID = new Color(0x9C9C9C);
    private static final Color SIGNATURE = new Color(0x6F6F6F);

    private OfficialDocumentPdf() {}

    static byte[] render(String title, String campusCode, boolean draft, List<String> introduction, List<Table> tables,
            String scope, String signatories) {
        long sourceSize = introduction.stream().mapToLong(String::length).sum() + scope.length() + signatories.length();
        for (var table : tables) {
            sourceSize += table.heading().length() + table.notes().stream().mapToLong(String::length).sum()
                    + table.columns().stream().mapToLong(String::length).sum()
                    + table.rows().stream().flatMap(List::stream).mapToLong(String::length).sum();
        }
        if (sourceSize > 250_000) throw new ResponseStatusException(HttpStatus.PAYLOAD_TOO_LARGE,
                "The academic document exceeds 250,000 printable source characters. Select fewer terms or correct oversized source fields.");
        try (var document = new PDDocument(); var bytes = new ByteArrayOutputStream();
             var layout = new Layout(document, title, campusCode, draft)) {
            layout.newPage();
            for (String line : introduction) layout.paragraph(line);
            for (var table : tables) layout.table(table);
            layout.paragraph(scope);
            layout.paragraph(draft ? "Proposed signatories for layout review" : "Authorized signatories");
            for (String name : signatories.split("\\R")) layout.signature(name);
            layout.finishPages();
            document.save(bytes);
            return bytes.toByteArray();
        } catch (IOException error) {
            throw new ResponseStatusException(HttpStatus.INTERNAL_SERVER_ERROR, "The academic document PDF could not be generated.", error);
        }
    }

    private static final class Layout implements AutoCloseable {
        private final PDDocument document;
        private final PDFont font;
        private final PDImageXObject logo;
        private final String title;
        private final boolean draft;
        private PDPageContentStream content;
        private float y;

        Layout(PDDocument document, String title, String campusCode, boolean draft) throws IOException {
            this.document = document;
            this.title = title;
            this.draft = draft;
            logo = PdfBranding.loadCampusLogo(document, campusCode);
            try (var stream = OfficialDocumentPdf.class.getResourceAsStream(
                    "/org/apache/pdfbox/resources/ttf/LiberationSans-Regular.ttf")) {
                if (stream == null) throw new IOException("Bundled academic document font is unavailable");
                font = PDType0Font.load(document, stream);
            }
        }

        void newPage() throws IOException {
            close();
            var page = new PDPage(PDRectangle.A4);
            document.addPage(page);
            content = new PDPageContentStream(document, page);
            content.drawImage(logo, LEFT, TOP - 83, 138, 138f * logo.getHeight() / logo.getWidth());
            if (draft) text("DRAFT - NOT FOR OFFICIAL RELEASE", LEFT + WIDTH - 176, TOP - 45, 9, false);
            text(title, LEFT, TOP - 102, 19, false);
            content.setStrokingColor(TURQUOISE);
            content.moveTo(LEFT, TOP - 112);
            content.lineTo(LEFT + WIDTH, TOP - 112);
            content.stroke();
            y = TOP - 125;
        }

        private void text(String value, float x, float baseline, float size, boolean white) throws IOException {
            content.setNonStrokingColor(white ? Color.WHITE : INK);
            content.beginText();
            content.setFont(font, size);
            content.newLineAtOffset(x, baseline);
            content.showText(value);
            content.endText();
        }

        private List<String> wrap(String value, float available) throws IOException {
            var lines = new ArrayList<String>();
            for (String paragraph : value.split("\\R", -1)) {
                StringBuilder line = new StringBuilder();
                float used = 0;
                for (int codePoint : paragraph.codePoints().toArray()) {
                    String glyph = Character.toString(codePoint);
                    if (Character.isISOControl(codePoint)) throw new ResponseStatusException(
                            HttpStatus.UNPROCESSABLE_ENTITY, "Academic records contain a nonprintable character.");
                    float width;
                    try {
                        width = font.getStringWidth(glyph) * SIZE / 1000;
                    } catch (IllegalArgumentException error) {
                        throw new ResponseStatusException(HttpStatus.UNPROCESSABLE_ENTITY,
                                "The configured font cannot represent U+" + Integer.toHexString(codePoint).toUpperCase(java.util.Locale.ROOT) + ".");
                    }
                    if (used + width > available && !line.isEmpty()) {
                        int space = line.lastIndexOf(" ");
                        if (space > 0 && space >= line.length() / 2) {
                            lines.add(line.substring(0, space));
                            line.delete(0, space + 1);
                            used = font.getStringWidth(line.toString()) * SIZE / 1000;
                        } else {
                            lines.add(line.toString());
                            line.setLength(0);
                            used = 0;
                        }
                    }
                    line.append(glyph);
                    used += width;
                }
                lines.add(line.toString());
            }
            return lines;
        }

        void paragraph(String value) throws IOException {
            for (String line : wrap(value, WIDTH)) {
                if (y - LINE < BOTTOM) newPage();
                text(line, LEFT, y - SIZE, SIZE, false);
                y -= LINE;
            }
            y -= 4;
        }

        private void band(String heading) throws IOException {
            var lines = wrap(heading, WIDTH - 12);
            for (String line : lines) {
                if (y - 17 < BOTTOM) newPage();
                content.setNonStrokingColor(TURQUOISE);
                content.addRect(LEFT, y - 17, WIDTH, 17);
                content.fill();
                text(line, LEFT + 6, y - 12, SIZE, true);
                y -= 17;
            }
        }

        private List<List<String>> cells(List<String> values, List<Float> widths) throws IOException {
            var cells = new ArrayList<List<String>>();
            for (int i = 0; i < widths.size(); i++) cells.add(wrap(values.get(i), WIDTH * widths.get(i) - 10));
            return cells;
        }

        private void row(List<List<String>> cells, List<Float> widths, int offset, int count, boolean header) throws IOException {
            float height = count * LINE + 8;
            float x = LEFT;
            for (int i = 0; i < cells.size(); i++) {
                float width = WIDTH * widths.get(i);
                if (header) {
                    content.setNonStrokingColor(HEADER_FILL);
                    content.addRect(x, y - height, width, height);
                    content.fill();
                }
                content.setStrokingColor(GRID);
                content.setLineWidth(.45f);
                content.addRect(x, y - height, width, height);
                content.stroke();
                var cell = cells.get(i);
                for (int j = 0; j < count && offset + j < cell.size(); j++)
                    text(cell.get(offset + j), x + 5, y - 12 - j * LINE, SIZE, false);
                x += width;
            }
            y -= height;
        }

        private void tableHeading(Table table, List<List<String>> headers, int headerLines) throws IOException {
            band(table.heading());
            row(headers, table.widths(), 0, headerLines, true);
        }

        void table(Table table) throws IOException {
            var headers = cells(table.columns(), table.widths());
            int headerLines = headers.stream().mapToInt(List::size).max().orElseThrow();
            y -= 8;
            for (String note : table.notes()) paragraph(note);
            float headingHeight = 17 * wrap(table.heading(), WIDTH - 12).size() + headerLines * LINE + 8;
            if (y - headingHeight - LINE - 8 < BOTTOM) newPage();
            tableHeading(table, headers, headerLines);
            for (var values : table.rows()) {
                var cells = cells(values, table.widths());
                int total = cells.stream().mapToInt(List::size).max().orElseThrow();
                if (y - (total * LINE + 8) < BOTTOM) {
                    newPage();
                    tableHeading(table, headers, headerLines);
                }
                for (int offset = 0; offset < total;) {
                    int count = Math.min(total - offset, (int) ((y - BOTTOM - 8) / LINE));
                    if (count > 0) {
                        row(cells, table.widths(), offset, count, false);
                        offset += count;
                    }
                    if (offset < total) {
                        newPage();
                        tableHeading(table, headers, headerLines);
                    }
                }
            }
        }

        void signature(String name) throws IOException {
            if (y - 45 < BOTTOM) newPage();
            y -= 24;
            content.setStrokingColor(SIGNATURE);
            content.moveTo(LEFT, y);
            content.lineTo(LEFT + 220, y);
            content.stroke();
            y -= 4;
            paragraph(name);
        }

        void finishPages() throws IOException {
            close();
            int total = document.getNumberOfPages();
            for (int i = 0; i < total; i++) {
                try (var footer = new PDPageContentStream(document, document.getPage(i), PDPageContentStream.AppendMode.APPEND, true, true)) {
                    footer.setNonStrokingColor(INK);
                    footer.beginText();
                    footer.setFont(font, 8);
                    footer.newLineAtOffset(LEFT, 30);
                    footer.showText("ICI Local 2.0 | Page " + (i + 1) + " of " + total);
                    footer.endText();
                }
            }
        }

        @Override public void close() throws IOException {
            if (content != null) {
                content.close();
                content = null;
            }
        }
    }
}
