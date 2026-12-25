package ph.edu.ici.documents;

import java.util.List;
import java.util.Map;
import org.apache.pdfbox.Loader;
import org.apache.pdfbox.pdmodel.graphics.image.PDImageXObject;
import org.apache.pdfbox.text.PDFTextStripper;
import org.junit.jupiter.api.Test;
import ph.edu.ici.reporting.ReportDocuments;

import static org.assertj.core.api.Assertions.assertThat;

class OfficialDocumentBrandingTest {
    @Test
    void bothDocumentTypesEmbedTheLogoForTheSelectedCampus() throws Exception {
        var assets = Map.of("ILIGAN", "iligan", "KAPATAGAN", "kapatagan", "BUGO", "cdo");
        for (var entry : assets.entrySet()) {
            try (var asset = getClass().getResourceAsStream("/branding/campus-" + entry.getValue() + ".png")) {
                assertThat(asset).isNotNull();
                byte[] source = asset.readAllBytes();
                for (String title : List.of("FORM137 - Academic Record", "TOR - Academic Record")) {
                    byte[] pdf = OfficialDocumentPdf.render(title, entry.getKey(), true, List.of("Synthetic record"),
                            List.of(), "Sample scope", "Sample registrar");
                    try (var document = Loader.loadPDF(pdf)) {
                        var resources = document.getPage(0).getResources();
                        var names = resources.getXObjectNames().iterator();
                        assertThat(names.hasNext()).isTrue();
                        var actual = (PDImageXObject) resources.getXObject(names.next());
                        var expected = PDImageXObject.createFromByteArray(document, source, "expected campus");
                        assertThat(actual.getWidth()).isEqualTo(expected.getWidth());
                        assertThat(actual.getHeight()).isEqualTo(expected.getHeight());
                        try (var actualPixels = actual.getCOSObject().createInputStream();
                             var expectedPixels = expected.getCOSObject().createInputStream()) {
                            assertThat(actualPixels.readAllBytes()).isEqualTo(expectedPixels.readAllBytes());
                        }
                    }
                }
            }
        }
    }

    @Test
    void reportsBreakLongLinesBetweenWords() throws Exception {
        String line = "Sample, Student | STEM | Grade 11 | Iligan Main | Enrolled | missing documents | ".repeat(12).strip();
        try (var document = Loader.loadPDF(ReportDocuments.pdf("Sample report", List.of(line)))) {
            var printed = new PDFTextStripper().getText(document).lines().skip(2).map(String::strip).toList();
            assertThat(printed).hasSizeGreaterThan(5);
            assertThat(String.join(" ", printed)).isEqualTo(line);
        }
    }

    @Test
    void reportsEmbedTheOfficialLogo() throws Exception {
        try (var asset = getClass().getResourceAsStream("/branding/ici-logo-tagline.png");
             var document = Loader.loadPDF(ReportDocuments.pdf("Sample report", List.of("Synthetic row")))) {
            assertThat(asset).isNotNull();
            var resources = document.getPage(0).getResources();
            var actual = (PDImageXObject) resources.getXObject(resources.getXObjectNames().iterator().next());
            var expected = PDImageXObject.createFromByteArray(document, asset.readAllBytes(), "expected logo");
            try (var actualPixels = actual.getCOSObject().createInputStream();
                 var expectedPixels = expected.getCOSObject().createInputStream()) {
                assertThat(actualPixels.readAllBytes()).isEqualTo(expectedPixels.readAllBytes());
            }
        }
    }
}
