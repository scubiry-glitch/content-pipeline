// Extract selectable page text using the PDFKit installed with macOS.
#import <Foundation/Foundation.h>
#import <PDFKit/PDFKit.h>

int main(void) {
    @autoreleasepool {
        NSData *bytes = [[NSFileHandle fileHandleWithStandardInput] readDataToEndOfFile];
        PDFDocument *document = [[PDFDocument alloc] initWithData:bytes];
        if (!document || [document isLocked]) return 1;
        NSMutableArray<NSString *> *pages = [NSMutableArray arrayWithCapacity:document.pageCount];
        for (NSUInteger index = 0; index < document.pageCount; ++index) {
            [pages addObject:[document pageAtIndex:index].string ?: @""];
        }
        NSData *result = [NSJSONSerialization dataWithJSONObject:pages options:0 error:nil];
        if (!result) return 1;
        [[NSFileHandle fileHandleWithStandardOutput] writeData:result];
        return 0;
    }
}
