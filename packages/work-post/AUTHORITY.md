# @kf/work-post

Parses the work-item post grammar. Pure text in, structured lines out. No I/O, no clock, no
runtime dependencies.

Authority: none. It decides what a line says, never whether the caller may act on it; resolving
`@name` against people and applying operations happen elsewhere.
