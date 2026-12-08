// Turn the frames captured by rehearse.mjs into an H.264 .mp4, using only
// what macOS ships with. rehearse.mjs runs this when ffmpeg is not installed.
//
//   swift demo/encode-recording.swift <frames.tsv> <out.mp4>
//
// frames.tsv has one line per frame: the JPEG's path, a tab, and the time in
// seconds at which it appears. Each frame stays on screen until the next.

import AVFoundation
import CoreGraphics
import Foundation
import ImageIO

func fail(_ message: String) -> Never {
    FileHandle.standardError.write("encode-recording: \(message)\n".data(using: .utf8)!)
    exit(1)
}

let arguments = CommandLine.arguments
guard arguments.count == 3 else { fail("usage: encode-recording.swift <frames.tsv> <out.mp4>") }
let outURL = URL(fileURLWithPath: arguments[2])

guard let manifest = try? String(contentsOfFile: arguments[1], encoding: .utf8) else { fail("cannot read \(arguments[1])") }
let frames: [(path: String, at: Double)] = manifest.split(separator: "\n").compactMap { line in
    let parts = line.split(separator: "\t")
    guard parts.count == 2, let at = Double(parts[1]) else { return nil }
    return (String(parts[0]), at)
}
guard frames.count > 1 else { fail("need at least two frames") }

func loadImage(_ path: String) -> CGImage? {
    guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil) else { return nil }
    return CGImageSourceCreateImageAtIndex(source, 0, nil)
}

guard let first = loadImage(frames[0].path) else { fail("cannot read \(frames[0].path)") }
// H.264 wants even dimensions.
let width = first.width / 2 * 2
let height = first.height / 2 * 2

try? FileManager.default.removeItem(at: outURL)
guard let writer = try? AVAssetWriter(outputURL: outURL, fileType: .mp4) else { fail("cannot write \(outURL.path)") }
writer.shouldOptimizeForNetworkUse = true
let input = AVAssetWriterInput(mediaType: .video, outputSettings: [
    AVVideoCodecKey: AVVideoCodecType.h264,
    AVVideoWidthKey: width,
    AVVideoHeightKey: height,
    AVVideoCompressionPropertiesKey: [AVVideoAverageBitRateKey: 2_500_000],
])
input.expectsMediaDataInRealTime = false
let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [
    kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32ARGB,
    kCVPixelBufferWidthKey as String: width,
    kCVPixelBufferHeightKey as String: height,
])
writer.add(input)
guard writer.startWriting() else { fail("cannot start: \(writer.error?.localizedDescription ?? "unknown error")") }
writer.startSession(atSourceTime: .zero)

func append(_ image: CGImage, at seconds: Double) {
    guard let pool = adaptor.pixelBufferPool else { fail("no pixel buffer pool") }
    var made: CVPixelBuffer?
    CVPixelBufferPoolCreatePixelBuffer(nil, pool, &made)
    guard let buffer = made else { fail("cannot make a pixel buffer") }
    CVPixelBufferLockBaseAddress(buffer, [])
    let context = CGContext(
        data: CVPixelBufferGetBaseAddress(buffer), width: width, height: height, bitsPerComponent: 8,
        bytesPerRow: CVPixelBufferGetBytesPerRow(buffer), space: CGColorSpaceCreateDeviceRGB(),
        bitmapInfo: CGImageAlphaInfo.noneSkipFirst.rawValue)
    context?.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
    CVPixelBufferUnlockBaseAddress(buffer, [])
    while !input.isReadyForMoreMediaData { usleep(2000) }
    if !adaptor.append(buffer, withPresentationTime: CMTime(seconds: seconds, preferredTimescale: 600)) {
        fail("cannot append a frame: \(writer.error?.localizedDescription ?? "unknown error")")
    }
}

let start = frames[0].at
var lastImage = first
for frame in frames {
    autoreleasepool {
        guard let image = loadImage(frame.path) else { fail("cannot read \(frame.path)") }
        append(image, at: frame.at - start)
        lastImage = image
    }
}
// Hold the last frame for a second so the video does not end on a cut.
append(lastImage, at: frames[frames.count - 1].at - start + 1)

input.markAsFinished()
let done = DispatchSemaphore(value: 0)
writer.finishWriting { done.signal() }
done.wait()
guard writer.status == .completed else { fail("did not finish: \(writer.error?.localizedDescription ?? "unknown error")") }

// Optimizing for network use leaves a temporary copy beside the output.
let folder = outURL.deletingLastPathComponent()
for name in (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []
where name.hasPrefix(outURL.lastPathComponent + ".sb-") {
    try? FileManager.default.removeItem(at: folder.appendingPathComponent(name))
}
