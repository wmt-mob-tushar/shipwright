# Visual and UI
- Functional checks prove behaviour; visual checks prove appearance. Check both on every screen and in every state: default, focused, pressed, disabled, loading, empty, error, long content.
- **Look for:** cut-off or ellipsised text, overlap, misalignment, inconsistent spacing, fonts and colours, wrong or stretched images and icons, broken layout at each size, content under system bars, shadows or ripples outside their shape, untranslated text, typos, inconsistent capitalisation.
- Read every word on the screen. Compare the same component across screens: the product should agree with itself.
- **Comparing screenshots:** freeze or mask dynamic content (time, avatars, ads, random ids), disable animations or wait until they finish, use one consistent rendering environment, and review every baseline change. Use a small tolerance on full pages (about 0.5%) and zero tolerance only on small critical parts such as logos. Keep expected, actual and diff images as evidence.
