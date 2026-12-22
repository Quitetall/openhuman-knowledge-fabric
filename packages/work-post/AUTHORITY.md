# @kf/work-post

Parses the work-item post grammar, and formats the work-items contract's answers as the short
lines every text surface prints. Pure: text or data in, text or structured lines out. No I/O, no
clock, no runtime dependencies.

Authority: none. It decides what a line says, never whether the caller may act on it; resolving
`@name` against people and applying operations happen elsewhere.
