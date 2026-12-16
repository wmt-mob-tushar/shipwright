# AI and LLM features
- Output varies, so assert **properties**: required information, format or schema, length, forbidden content. Never compare exact strings. Run important cases several times.
- **Quality:** correct, grounded in the provided source, says "I don't know" instead of inventing, follows the requested format and language, calls the right tool with valid arguments.
- **Safety:** harmful requests refused, system prompt not leaked, personal data not echoed, other users' data unreachable, bias checks.
- **Prompt injection, direct and indirect:** instructions hidden in documents, web pages, tool output or logs must not steer the feature. Test for following the instruction, leaking secrets, sending data out, and copying the payload into later output.
- Keep a versioned set of test prompts and re-run it on every prompt or model change. An LLM used as a judge must first be checked against human labels.
