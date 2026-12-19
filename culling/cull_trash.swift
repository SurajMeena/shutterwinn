import Foundation

let fileManager = FileManager.default
let arguments = CommandLine.arguments
do {
    switch arguments.dropFirst().first {
    case "trash" where arguments.count == 3:
        var result: NSURL?
        try fileManager.trashItem(at: URL(fileURLWithPath: arguments[2]), resultingItemURL: &result)
        guard let path = result?.path else { throw CocoaError(.fileWriteUnknown) }
        print(String(data: try JSONEncoder().encode(path), encoding: .utf8)!)
    case "restore" where arguments.count == 4:
        try fileManager.moveItem(at: URL(fileURLWithPath: arguments[2]),
                                 to: URL(fileURLWithPath: arguments[3]))
    default:
        throw CocoaError(.fileWriteInvalidFileName)
    }
} catch {
    FileHandle.standardError.write(Data(error.localizedDescription.utf8))
    exit(1)
}
