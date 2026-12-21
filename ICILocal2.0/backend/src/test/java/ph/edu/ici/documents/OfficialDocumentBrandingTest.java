package ph.edu.ici.documents;

import java.util.List;
import java.util.Map;
import org.apache.pdfbox.Loader;
import org.apache.pdfbox.pdmodel.graphics.image.PDImageXObject;
import org.junit.jupiter.api.Test;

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

}
