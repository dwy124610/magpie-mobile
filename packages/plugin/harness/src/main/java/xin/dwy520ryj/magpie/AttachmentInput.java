package xin.dwy520ryj.magpie;

import java.awt.Color;
import java.awt.RenderingHints;
import java.awt.image.BufferedImage;
import java.io.File;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.Writer;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.zip.ZipFile;
import javax.imageio.IIOImage;
import javax.imageio.ImageIO;
import javax.imageio.ImageWriteParam;
import javax.xml.stream.XMLInputFactory;
import javax.xml.stream.XMLStreamConstants;
import org.apache.pdfbox.Loader;
import org.apache.pdfbox.text.PDFTextStripper;

final class AttachmentInput {
    private static final int TEXT_LIMIT = 32_000;
    private static final int IMAGE_LIMIT = 1024 * 1024;
    private static final String WORD = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

    private static final class TooLarge extends IOException {}

    static void run(String[] args) {
        try {
            if (args.length != 4) throw new IOException();
            Path source = Path.of(args[2]);
            Path output = Path.of(args[3]);
            switch (args[1]) {
                case "pdf", "docx" -> {
                    String text = (args[1].equals("pdf") ? pdf(source) : docx(source)).strip();
                    if (text.isEmpty()) System.exit(21);
                    Files.writeString(output, text, StandardCharsets.UTF_8);
                }
                case "jpeg", "png" -> image(source, output, args[1]);
                default -> throw new IOException();
            }
        } catch (TooLarge error) {
            System.exit(22);
        } catch (Exception error) {
            System.exit(20);
        }
    }

    private static final class Text extends Writer {
        private final StringBuilder value = new StringBuilder();

        @Override public void write(char[] input, int start, int length) throws IOException {
            if (value.length() + length > TEXT_LIMIT) throw new TooLarge();
            value.append(input, start, length);
        }
        @Override public void flush() {}
        @Override public void close() {}
        @Override public String toString() { return value.toString(); }
    }

    private static String pdf(Path source) throws IOException {
        try (var doc = Loader.loadPDF(source.toFile())) {
            if (doc.getNumberOfPages() > 100) throw new TooLarge();
            var text = new Text();
            new PDFTextStripper().writeText(doc, text);
            return text.toString();
        }
    }

    private static String docx(Path source) throws Exception {
        try (var zip = new ZipFile(source.toFile())) {
            var entry = zip.getEntry("word/document.xml");
            if (entry == null || zip.getEntry("[Content_Types].xml") == null) throw new IOException();
            if (entry.getSize() > 4L * 1024 * 1024) throw new TooLarge();
            var factory = XMLInputFactory.newFactory();
            factory.setProperty(XMLInputFactory.SUPPORT_DTD, false);
            factory.setProperty(XMLInputFactory.IS_SUPPORTING_EXTERNAL_ENTITIES, false);
            try (var input = new BoundedInput(zip.getInputStream(entry))) {
                var reader = factory.createXMLStreamReader(input);
                try {
                    var text = new Text();
                    boolean body = false;
                    while (reader.hasNext()) {
                        int event = reader.next();
                        if (event == XMLStreamConstants.DTD) throw new IOException();
                        if ((event != XMLStreamConstants.START_ELEMENT && event != XMLStreamConstants.END_ELEMENT)
                                || !WORD.equals(reader.getNamespaceURI())) continue;
                        String name = reader.getLocalName();
                        if (name.equals("body")) body = event == XMLStreamConstants.START_ELEMENT;
                        if (!body) continue;
                        if (event == XMLStreamConstants.START_ELEMENT && name.equals("t")) text.write(reader.getElementText());
                        else if (event == XMLStreamConstants.START_ELEMENT && name.equals("tab")) text.write('\t');
                        else if (event == XMLStreamConstants.START_ELEMENT && name.equals("br")) text.write('\n');
                        else if (event == XMLStreamConstants.END_ELEMENT && name.equals("p")) text.write('\n');
                    }
                    return text.toString();
                } finally { reader.close(); }
            }
        }
    }

    private static final class BoundedInput extends FilterInputStream {
        private int remaining = 4 * 1024 * 1024;

        BoundedInput(InputStream input) { super(input); }

        @Override public int read() throws IOException {
            int n = super.read();
            if (n >= 0 && --remaining < 0) throw new TooLarge();
            return n;
        }

        @Override public int read(byte[] out, int offset, int len) throws IOException {
            int n = in.read(out, offset, Math.min(len, remaining + 1));
            if (n > 0 && (remaining -= n) < 0) throw new TooLarge();
            return n;
        }
    }

    private static void image(Path source, Path output, String format) throws IOException {
        BufferedImage original;
        try (var input = ImageIO.createImageInputStream(source.toFile())) {
            if (input == null) throw new IOException();
            var readers = ImageIO.getImageReaders(input);
            if (!readers.hasNext()) throw new IOException();
            var reader = readers.next();
            try {
                if (!reader.getFormatName().equalsIgnoreCase(format)) throw new IOException();
                reader.setInput(input, true, true);
                int w = reader.getWidth(0), h = reader.getHeight(0);
                if (w < 1 || h < 1 || (long) w * h > 50_000_000L) throw new TooLarge();
                int sample = Math.max(1, Math.max(w, h) / 1600);
                var settings = reader.getDefaultReadParam();
                settings.setSourceSubsampling(sample, sample, 0, 0);
                original = reader.read(0, settings);
            } finally { reader.dispose(); }
        }

        double scale = Math.min(1, 1600.0 / Math.max(original.getWidth(), original.getHeight()));
        int width = Math.max(1, (int) (original.getWidth() * scale));
        int height = Math.max(1, (int) (original.getHeight() * scale));
        var processed = new BufferedImage(width, height, BufferedImage.TYPE_INT_RGB);
        var canvas = processed.createGraphics();
        try {
            canvas.setColor(Color.WHITE);
            canvas.fillRect(0, 0, width, height);
            canvas.setRenderingHint(RenderingHints.KEY_INTERPOLATION, RenderingHints.VALUE_INTERPOLATION_BILINEAR);
            canvas.drawImage(original, 0, 0, width, height, null);
        } finally { canvas.dispose(); }

        var writer = ImageIO.getImageWritersByFormatName("jpeg").next();
        try {
            for (float quality : new float[]{0.86f, 0.69f, 0.50f}) {
                Files.deleteIfExists(output);
                try (var stream = ImageIO.createImageOutputStream(new File(output.toString()))) {
                    writer.setOutput(stream);
                    var settings = writer.getDefaultWriteParam();
                    settings.setCompressionMode(ImageWriteParam.MODE_EXPLICIT);
                    settings.setCompressionQuality(quality);
                    writer.write(null, new IIOImage(processed, null, null), settings);
                }
                if (Files.size(output) <= IMAGE_LIMIT) return;
            }
            throw new TooLarge();
        } finally { writer.dispose(); }
    }
}
