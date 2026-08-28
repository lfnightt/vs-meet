# AI Agent Update Rules

This file defines the protocol that an AI Agent **must** follow when processing update requests for the MyMeet project.

---

## 1. Detecting an Update

When a user says any of the following (or equivalent in any language):

- "تغییر بده" / "تغییرش کن"
- "این قسمت را عوض کن"
- "یک قابلیت اضافه کن"
- "UI را تغییر بده"
- "این باگ را درست کن"
- "آپدیت جدید: ..."
- "Update: ..."
- "Fix: ..."
- "Add: ..."

**→ Treat it as a new Update.**

---

## 2. Update Protocol

### Step-by-step:

1. **Read `system/updates/updates.json`** to find the latest update ID.
2. **Determine the next Update ID** (latest + 1).
3. **Analyze the request** — understand what needs to change.
4. **Identify affected files** — list every file that needs modification.
5. **Check if new files are needed** — determine if new files must be created.
6. **Understand current architecture** — read the relevant files before modifying them.
7. **Apply changes** — make minimal, targeted modifications.
8. **Run tests** — execute `npm test` to verify nothing is broken.
9. **Update `system/updates/UPDATE.md`** — append a new entry.
10. **Update `system/updates/updates.json`** — add a new entry to the `updates` array.
11. **Review Git diff** — verify only intended changes were made.
12. **Ensure no secrets** — verify no tokens, passwords, or secrets are in the code.
13. **Create Git commit** — use the format: `Update #NNN: <short description>`
14. **Push to GitHub** (if connected).

---

## 3. Rules for AI Agents

### DO:

- ✅ Read files before modifying them.
- ✅ Make minimal changes — only modify what's necessary.
- ✅ Preserve existing architecture and patterns.
- ✅ Keep existing functionality working.
- ✅ Follow the established code style.
- ✅ Add comments for complex logic.
- ✅ Run tests after changes.
- ✅ Update both UPDATE.md and updates.json.
- ✅ Use clear, descriptive commit messages.

### DON'T:

- ❌ Rewrite entire files for small changes.
- ❌ Break existing features.
- ❌ Commit secrets, tokens, or credentials.
- ❌ Modify .env or secrets files.
- ❌ Change the project structure unnecessarily.
- ❌ Add unrelated changes.
- ❌ Skip running tests.
- ❌ Commit without verifying the diff.

---

## 4. File Modification Priority

When an update is requested, prioritize reading and modifying files in this order:

1. The specific file(s) mentioned in the request.
2. Files directly related to the change.
3. Configuration files if needed.
4. Test files to verify the change.

---

## 5. Commit Message Format

```
Update #NNN: <Short description of the change>
```

Examples:
```
Update #002: Add screen sharing button
Update #003: Fix WebRTC connection timeout
Update #004: Improve mobile responsive layout
```

---

## 6. Version Bumping Rules

| Change Type | Version Bump | Example |
|-------------|-------------|---------|
| Bug fix | Patch (0.1.0 → 0.1.1) | Fix mic toggle not working |
| New feature | Minor (0.1.1 → 0.2.0) | Add screen sharing |
| Breaking change | Major (0.2.0 → 1.0.0) | Redesign room system |

---

## 7. Safety Checklist

Before committing an update, verify:

- [ ] No `.env` files in the commit
- [ ] No hardcoded secrets or tokens
- [ ] No `node_modules/` in the commit
- [ ] All existing tests pass
- [ ] Git diff shows only intended changes
- [ ] UPDATE.md and updates.json are updated
- [ ] Commit message follows the format
