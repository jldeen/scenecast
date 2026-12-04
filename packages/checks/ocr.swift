// The text in pictures, read offline with macOS Vision: swift ocr.swift a.png b.png → [["line", …], …] (JSON, one
// list per picture, top to bottom). Used by diff-reference.mjs for a reference video's frames.
import Foundation
import Vision

var out: [[String]] = []
for path in CommandLine.arguments.dropFirst() {
  let request = VNRecognizeTextRequest()
  request.recognitionLevel = .accurate
  request.usesLanguageCorrection = false
  let handler = VNImageRequestHandler(url: URL(fileURLWithPath: path), options: [:])
  try handler.perform([request])
  let lines = (request.results ?? [])
    .sorted { $0.boundingBox.minY > $1.boundingBox.minY }
    .compactMap { $0.topCandidates(1).first?.string }
  out.append(lines)
}
FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: out))
