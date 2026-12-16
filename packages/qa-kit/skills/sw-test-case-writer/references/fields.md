# Test case fields

- **code**: `TC_<MODULE>_<NNN>`. Leave it out for a new case (numbered after the module's existing cases);
  give it only to update that case. Never reuse a code.
- **title**: one behaviour as a verifiable statement: "Verify login is rejected for an unregistered email".
  Not "Login test", not two behaviours joined with "and".
- **module**: the module id from docs/05-modules (every case belongs to one). App and web are separate modules.
- **ac**: the acceptance criterion it proves (AC-<module>-NN); leave empty only for recommendation cases.
- **type**: Functional | Negative | Boundary | Edge Case | UI | Content | Usability | Security |
  Accessibility | Performance | Compatibility | Regression | Smoke (Content = spelling, labels, messages).
- **priority**: Critical (blocks release / core flow) | High | Medium | Low.
- **preconditions**: starting state: app installed and launched, logged in or out, which role, feature flag,
  network state, existing data. Cite the requirement ("docs/03-prd.md §3.2").
- **testData**: exact inputs. **steps**: one user action per item. **expected**: the observable result.

## Basis (say it in the title or preconditions when not plain scope)
- scope: the documents state the behaviour; pass/fail against them.
- recommendation: a useful robustness, security, usability or accessibility check the documents don't state.
- clarification: a value or behaviour is not settled (a time limit, a range, what happens after delete).
  Write steps and an observable result without an invented value, and list the exact question for the PM.
