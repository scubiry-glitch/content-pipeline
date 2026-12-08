// Offline extraction for scanned minutes on macOS. Read the source bytes on stdin.
import AppKit
import PDFKit
import Vision

func recognize(_ image: CGImage) throws -> String {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.recognitionLanguages = ["zh-Hans", "en-US"]
    try VNImageRequestHandler(cgImage: image).perform([request])
    return (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: "\n")
}

func extract(_ data: Data, pdf: Bool) throws -> String {
    if pdf {
        guard let document = PDFDocument(data: data), !document.isLocked else { throw CocoaError(.fileReadCorruptFile) }
        var pages: [String] = []
        for index in 0..<document.pageCount {
            guard let page = document.page(at: index) else { throw CocoaError(.fileReadCorruptFile) }
            if let text = page.string, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                pages.append(text)
            } else {
                let bounds = page.bounds(for: .mediaBox)
                let scale = 2200 / max(1, max(bounds.width, bounds.height))
                let image = page.thumbnail(of: NSSize(width: bounds.width * scale, height: bounds.height * scale), for: .mediaBox)
                guard let cg = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else { throw CocoaError(.fileReadCorruptFile) }
                pages.append(try recognize(cg))
            }
        }
        return pages.joined(separator: "\n\n")
    }
    guard let source = CGImageSourceCreateWithData(data as CFData, nil),
          let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else { throw CocoaError(.fileReadCorruptFile) }
    return try recognize(image)
}

do {
    let result = try extract(FileHandle.standardInput.readDataToEndOfFile(), pdf: CommandLine.arguments.last == "pdf")
    FileHandle.standardOutput.write(Data(result.utf8))
} catch {
    FileHandle.standardError.write(Data("无法提取文件文字\n".utf8))
    exit(1)
}
