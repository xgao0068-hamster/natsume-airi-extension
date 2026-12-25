// 问大模型的框选：把截下来的那一块图认成文字（macOS 自带的 Vision，本机做，不联网）。
// 用法：ocr 图片路径 → 按行输出认出的字（简体中文 + 英文）。认不出东西就输出空。
// 二进制不进 git：ask.lua 发现没有或比源码旧，就用 swiftc 现编一个（约 1.5 秒）。
import AppKit
import Foundation
import Vision

// `ocr --copy 图片路径`：认出的字直接放进剪贴板，只打印字数（扩展用它，字不经过扩展的进程）。
let copy = CommandLine.arguments.count > 2 && CommandLine.arguments[1] == "--copy"
let path = copy ? CommandLine.arguments[2] : (CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "")
guard let img = NSImage(contentsOfFile: path),
      let cg = img.cgImage(forProposedRect: nil, context: nil, hints: nil) else { exit(2) }
let req = VNRecognizeTextRequest()
req.recognitionLevel = .accurate
req.recognitionLanguages = ["zh-Hans", "en-US"]
req.usesLanguageCorrection = true
do { try VNImageRequestHandler(cgImage: cg).perform([req]) } catch { exit(3) }
// 按从上到下、从左到右排（Vision 的坐标原点在左下）
let obs = (req.results ?? []).sorted {
  abs($0.boundingBox.midY - $1.boundingBox.midY) > 0.01 ? $0.boundingBox.midY > $1.boundingBox.midY : $0.boundingBox.minX < $1.boundingBox.minX
}
var text = obs.compactMap { $0.topCandidates(1).first?.string }.joined(separator: "\n")
if copy {
  while let last = text.last, last.isWhitespace { text.removeLast() }
  if !text.isEmpty {
    NSPasteboard.general.clearContents()
    guard NSPasteboard.general.setString(text, forType: .string) else { exit(4) }
  }
  print(text.unicodeScalars.count)
} else {
  print(text)
}
