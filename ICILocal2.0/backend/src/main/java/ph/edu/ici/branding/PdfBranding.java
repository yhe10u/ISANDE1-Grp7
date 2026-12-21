package ph.edu.ici.branding;

import java.io.IOException;
import org.apache.pdfbox.pdmodel.PDDocument;
import org.apache.pdfbox.pdmodel.graphics.image.PDImageXObject;

public final class PdfBranding {
    private PdfBranding() {}

    public static PDImageXObject loadLogo(PDDocument document) throws IOException {
        return load(document, "ici-local-2-logo");
    }

    public static PDImageXObject loadCampusLogo(PDDocument document, String campusCode) throws IOException {
        String asset = switch (campusCode) {
            case "ILIGAN" -> "campus-iligan";
            case "KAPATAGAN" -> "campus-kapatagan";
            case "BUGO" -> "campus-cdo";
            default -> throw new org.springframework.web.server.ResponseStatusException(
                    org.springframework.http.HttpStatus.CONFLICT, "No school logo is configured for this campus.");
        };
        return load(document, asset);
    }

    private static PDImageXObject load(PDDocument document, String asset) throws IOException {
        try (var stream = PdfBranding.class.getResourceAsStream("/branding/" + asset + ".png")) {
            if (stream == null) throw new IOException("Bundled ICI Local logo is unavailable");
            return PDImageXObject.createFromByteArray(document, stream.readAllBytes(), asset);
        }
    }
}
