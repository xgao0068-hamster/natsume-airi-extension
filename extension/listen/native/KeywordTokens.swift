import Foundation

private let bakedKeywords = [
    "夏目": "x ià m ù",
    "natsume": "N AA2 T S UW1 M EY0",
    "控制台": "k òng zh ì t ái",
]
private let pinyinInitials: Set<Character> = Set("bpmfdtnlgkhjqxrzcsyw")
func keywordTokens(_ word: String, lexicon: [String: String], known: Set<String>) -> String? {
    if let baked = bakedKeywords[word.lowercased()] { return baked }
    var tokens: [String] = []
    for part in word.split(whereSeparator: \.isWhitespace) {
        if part.unicodeScalars.allSatisfy(\.isASCII) {
            guard let phones = lexicon[part.lowercased()] else { return nil }
            tokens.append(contentsOf: phones.split(whereSeparator: \.isWhitespace).map(String.init))
            continue
        }
        let pinyin = NSMutableString(string: String(part))
        guard CFStringTransform(pinyin as CFMutableString, nil, kCFStringTransformMandarinLatin, false) else { return nil }
        for syllable in (pinyin as String).precomposedStringWithCanonicalMapping.split(whereSeparator: \.isWhitespace) {
            guard let first = syllable.first, pinyinInitials.contains(first) else {
                tokens.append(String(syllable))
                continue
            }
            let split = ["zh", "ch", "sh"].first { syllable.hasPrefix($0) } ?? String(first)
            let final = String(syllable.dropFirst(split.count))
            if known.contains(split), known.contains(final) {
                tokens += [split, final]
            } else {
                tokens.append(String(syllable))
            }
        }
    }
    return tokens.joined(separator: " ")
}
