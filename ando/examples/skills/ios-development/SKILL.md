---
name: ios-development
description: Use when implementing or debugging iPhone/iPadOS features in Swift or SwiftUI
---

# iOS development

1. Confirm the target iOS/iPadOS version and the Xcode version before writing code.
2. Read the existing project structure and follow its architecture and naming.
3. Prefer SwiftUI; drop to UIKit only when SwiftUI lacks the capability, and say why.
4. Guard newer APIs with `#available` when the deployment target is older.
5. Keep views small; move state and side effects into observable models.
6. Build and test with `xcodebuild test -scheme <Scheme> -destination 'platform=iOS Simulator,name=iPhone 16'`.
7. Fix compiler warnings you introduced; do not silence them.
8. When debugging, reproduce first, then change one thing at a time.
9. Report evidence: the exact command run, pass/fail counts, and any remaining failures.
