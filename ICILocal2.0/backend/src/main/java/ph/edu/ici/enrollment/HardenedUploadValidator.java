package ph.edu.ici.enrollment;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.security.MessageDigest;
import java.util.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;

/**
 * Reusable hardened upload validator for public enrollment submissions (ICI2-109).
 *
 * Enforces:
 * - Plain filename check (rejects paths, traversal segments, and control characters)
 * - Per-file and per-request total size limits (413 Payload Too Large)
 * - Allowlisted magic-byte content inspection (PDF, PNG, JPEG), rejecting renamed/disguised files
 * - Extension and declared media-type consistency with detected magic bytes
 * - Malware screening before acceptance
 * - Randomized UUID storage key and optional private filesystem persistence outside any web root
 */
@Component
public class HardenedUploadValidator {
    public record ValidatedUpload(
        String code,
        String originalFilename,
        String mediaType,
        byte[] content,
        String sha256,
        String storageKey
    ) {
        public int sizeBytes() {
            return content.length;
        }
    }

    private static final Map<String, Set<String>> EXTENSIONS_BY_TYPE = Map.of(
        "application/pdf", Set.of("pdf"),
        "image/png", Set.of("png"),
        "image/jpeg", Set.of("jpg", "jpeg")
    );

    private final UploadMalwareScanner malwareScanner;
    private final long maxFileBytes;
    private final long maxRequestBytes;
    private final int maxFiles;
    private final String privateStorageDir;

    public HardenedUploadValidator(
        UploadMalwareScanner malwareScanner,
        @Value("${ici.public-upload.max-file-bytes:2097152}") long maxFileBytes,
        @Value("${ici.public-upload.max-request-bytes:5242880}") long maxRequestBytes,
        @Value("${ici.public-upload.max-files:5}") int maxFiles,
        @Value("${ici.public-upload.storage-dir:}") String privateStorageDir
    ) {
        this.malwareScanner = malwareScanner;
        this.maxFileBytes = maxFileBytes;
        this.maxRequestBytes = maxRequestBytes;
        this.maxFiles = maxFiles;
        this.privateStorageDir = privateStorageDir == null ? "" : privateStorageDir.trim();
    }

    public List<ValidatedUpload> validateAll(
        List<String> documentCodes,
        List<MultipartFile> files,
        Set<String> validRequirementCodes
    ) {
        List<String> codes = documentCodes == null ? List.of() : documentCodes;
        List<MultipartFile> uploads = files == null ? List.of() : files;
        if (!uploads.isEmpty() && codes.size() != uploads.size()) {
            throw error(HttpStatus.BAD_REQUEST, "Each uploaded document must specify its requirement code.");
        }
        if (uploads.size() > maxFiles) {
            throw error(
                HttpStatus.PAYLOAD_TOO_LARGE,
                "At most " + maxFiles + " requirement files may be uploaded per submission."
            );
        }

        List<ValidatedUpload> validated = new ArrayList<>();
        Set<String> seenCodes = new HashSet<>();
        long totalBytes = 0L;

        for (int i = 0; i < uploads.size(); i++) {
            MultipartFile file = uploads.get(i);
            if (file == null || file.isEmpty()) {
                continue;
            }
            String code = codes.get(i) == null ? "" : codes.get(i).trim();
            if (code.isBlank() || !validRequirementCodes.contains(code)) {
                throw error(HttpStatus.BAD_REQUEST, "Unknown requirement document type: " + codes.get(i));
            }
            if (!seenCodes.add(code)) {
                throw error(HttpStatus.BAD_REQUEST, "Duplicate upload for requirement: " + code);
            }
            if (file.getSize() > maxFileBytes) {
                throw error(
                    HttpStatus.PAYLOAD_TOO_LARGE,
                    "Each uploaded file must be at most " + formatBytes(maxFileBytes) + "."
                );
            }

            String filename = validatePlainFilename(file.getOriginalFilename());

            byte[] bytes;
            try {
                bytes = file.getBytes();
            } catch (IOException e) {
                throw error(HttpStatus.BAD_REQUEST, "Unable to read uploaded file " + filename + ".");
            }
            if (bytes.length == 0) {
                throw error(HttpStatus.BAD_REQUEST, "Uploaded file " + filename + " is empty.");
            }
            if (bytes.length > maxFileBytes) {
                throw error(
                    HttpStatus.PAYLOAD_TOO_LARGE,
                    "Each uploaded file must be at most " + formatBytes(maxFileBytes) + "."
                );
            }
            totalBytes += bytes.length;
            if (totalBytes > maxRequestBytes) {
                throw error(
                    HttpStatus.PAYLOAD_TOO_LARGE,
                    "Combined uploads exceed the " + formatBytes(maxRequestBytes) + " per-request limit."
                );
            }

            String detectedType = detectMagicMediaType(bytes);
            if (detectedType == null) {
                throw error(
                    HttpStatus.BAD_REQUEST,
                    "Unsupported or disguised file content for " + filename + ". Upload a genuine PDF, PNG, or JPEG file."
                );
            }

            String ext = fileExtension(filename);
            Set<String> expectedExts = EXTENSIONS_BY_TYPE.get(detectedType);
            if (expectedExts == null || !expectedExts.contains(ext)) {
                throw error(
                    HttpStatus.BAD_REQUEST,
                    "File extension does not match the actual content of " + filename + ". Upload a genuine PDF, PNG, or JPEG file."
                );
            }

            String declaredType = normalizeDeclaredType(file.getContentType());
            if (!declaredType.isBlank()
                && !"application/octet-stream".equals(declaredType)
                && !declaredType.equals(detectedType)) {
                throw error(
                    HttpStatus.BAD_REQUEST,
                    "Declared media type does not match the actual content of " + filename + "."
                );
            }

            malwareScanner.scan(bytes, detectedType, filename);

            validated.add(new ValidatedUpload(
                code,
                filename,
                detectedType,
                bytes,
                sha256Hex(bytes),
                UUID.randomUUID().toString()
            ));
        }

        return validated;
    }

    /**
     * Optional private disk persistence outside the public web root when ici.public-upload.storage-dir
     * is configured. Always uses the randomized UUID storageKey as filename (never the client filename).
     */
    public void persistPrivateCopyIfConfigured(ValidatedUpload upload) {
        if (privateStorageDir.isBlank()) {
            return;
        }
        try {
            Path root = Path.of(privateStorageDir).toAbsolutePath().normalize();
            Files.createDirectories(root);
            Path target = root.resolve(upload.storageKey()).normalize();
            if (!target.startsWith(root)) {
                throw error(HttpStatus.INTERNAL_SERVER_ERROR, "Invalid private storage target.");
            }
            Files.write(target, upload.content(), StandardOpenOption.CREATE_NEW, StandardOpenOption.WRITE);
        } catch (ResponseStatusException rse) {
            throw rse;
        } catch (IOException io) {
            throw new ResponseStatusException(
                HttpStatus.INTERNAL_SERVER_ERROR,
                "Unable to store uploaded file securely."
            );
        }
    }

    public static String detectMagicMediaType(byte[] bytes) {
        if (bytes == null) return null;
        if (bytes.length >= 5
            && new String(bytes, 0, 5, StandardCharsets.US_ASCII).equals("%PDF-")) {
            return "application/pdf";
        }
        if (bytes.length >= 8
            && (bytes[0] & 0xFF) == 0x89
            && bytes[1] == 0x50
            && bytes[2] == 0x4E
            && bytes[3] == 0x47
            && bytes[4] == 0x0D
            && bytes[5] == 0x0A
            && bytes[6] == 0x1A
            && bytes[7] == 0x0A) {
            return "image/png";
        }
        if (bytes.length >= 4
            && (bytes[0] & 0xFF) == 0xFF
            && (bytes[1] & 0xFF) == 0xD8
            && (bytes[2] & 0xFF) == 0xFF) {
            int marker = bytes[3] & 0xFF;
            if ((marker >= 0xE0 && marker <= 0xEF)
                || marker == 0xDB
                || marker == 0xC0
                || marker == 0xC2
                || marker == 0xFE) {
                return "image/jpeg";
            }
        }
        return null;
    }

    public static String validatePlainFilename(String raw) {
        String filename = raw == null ? "" : raw.trim();
        if (filename.isBlank()
            || filename.length() > 200
            || filename.contains("/")
            || filename.contains("\\")
            || filename.contains("..")
            || filename.chars().anyMatch(c -> c < 32 || c == 127)) {
            throw new ResponseStatusException(
                HttpStatus.BAD_REQUEST,
                "Use a plain filename without paths or control characters."
            );
        }
        return filename;
    }

    private static String normalizeDeclaredType(String raw) {
        if (raw == null || raw.isBlank()) return "";
        String base = raw.split(";")[0].trim().toLowerCase(Locale.ROOT);
        return "image/jpg".equals(base) ? "image/jpeg" : base;
    }

    private static String fileExtension(String filename) {
        int dot = filename.lastIndexOf('.');
        if (dot < 0 || dot == filename.length() - 1) return "";
        return filename.substring(dot + 1).toLowerCase(Locale.ROOT);
    }

    private static String sha256Hex(byte[] bytes) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        } catch (Exception e) {
            throw new IllegalStateException("SHA-256 unavailable", e);
        }
    }

    public static String formatBytes(long size) {
        if (size < 1024) return size + " B";
        if (size < 1024 * 1024) return String.format(Locale.ROOT, "%.1f KB", size / 1024.0);
        return String.format(Locale.ROOT, "%.2f MB", size / (1024.0 * 1024.0));
    }

    private static ResponseStatusException error(HttpStatus status, String message) {
        return new ResponseStatusException(status, message);
    }
}
