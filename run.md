# Run Ale in Your Browser

Ale's dashboard is a local web app. You use it in your browser, while two
terminal commands keep the dashboard and Ale's work loop running. It is not a
hosted website: the dashboard is available only on your own computer.

## 1. Open a terminal in the project

In VS Code, choose **Terminal → New Terminal**. Make sure the terminal is at
the Ale project root, then activate the virtual environment:

```bash
source .venv/bin/activate
```

If this is a fresh checkout, install Ale first:

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -e .
```

Confirm the package loads:

```bash
python -c "import ale; print('Ale is ready')"
```

If this import fails on macOS, run `python -m ale install` from the project
root, then retry the import.

## 2. Configure before prospecting or sending

Ale needs a real product profile and working credentials before it can run a
useful campaign.

1. Train Ale from the actual business website:

   ```bash
   ale train https://your-company.example
   ```

   Replace the example URL with the business's real website.
2. Review `ale.local.yaml`. Replace every placeholder with accurate company,
   sender, product, offer, and target-customer information.
3. Configure an AI provider and an email mailbox. Follow the relevant guides
   for [Codex](docs/codex.md), [OpenAI-compatible APIs](docs/openai-compatible.md),
   [Microsoft 365](docs/microsoft365.md), or [email and sending](docs/approval-and-sending.md).
4. Configure an email-verification service. Without one, addresses remain
   unverified guesses and are not eligible to send.
5. Keep `channels.email.require_approval: true`. New emails should wait for
   your review in the Outbox.
6. Warm up a new sending mailbox before cold email. Check with
   `ale trulyinbox` and `ale warmup`.

Do not put API keys, mailbox passwords, dashboard links, or real prospect data
in this file or commit them to the repository.

## 3. Start the dashboard

In the first terminal, from the project root:

```bash
source .venv/bin/activate
ale dashboard
```

Ale prints a private link. Open that link in your browser. Keep it private:
the link grants access to the local dashboard. If you need the link again,
run `ale dashboard --url` in another terminal.

The dashboard listens on this computer only. Do not expose it to the public
internet or share its private link.

## 4. Set up and review in the browser

Use the dashboard to work through the setup and pipeline:

1. **Your company / Settings:** check your sender identity, product, offer,
   provider, quiet hours, and send limits.
2. **Signals:** review the signal catalog and confirm only signals you want
   Ale to collect. Free signals can be enabled with `ale signals --confirm free`.
3. **Discover:** review the provider and cost estimate before running a search.
   The default OpenStreetMap source is free; paid sources incur charges.
4. **Companies and Contacts:** check that the results fit your target profile.
5. **Outbox:** inspect each draft and verify any claim about a prospect's
   website before approving it. Nothing should send without your approval.

For a first trial, use the free discovery source and do not approve any email
until the sender, offer, recipient, address status, and message have all been
checked.

## 5. Start Ale's work loop

The dashboard displays Ale, but the work loop runs separately. Open a second
VS Code terminal and run:

```bash
source .venv/bin/activate
ale run
```

Leave both terminals open: one for `ale dashboard`, one for `ale run`. Use the
browser dashboard to monitor the pipeline, review the Outbox, and follow
replies. Press **Ctrl+C** in the relevant terminal to stop either process.

## 6. Check status and pause sending

Useful commands, run from an activated environment:

```bash
ale status
ale usage
ale warmup
ale outbox
```

To pause or resume outbound sending:

```bash
ale sending pause
ale sending resume
```

## Before the first real send

- [ ] The company and product profile contains no placeholders.
- [ ] The AI provider and mailbox are configured and tested.
- [ ] Email verification is configured and the mailbox is warmed up.
- [ ] The target audience and confirmed signals are intentional.
- [ ] Discovery costs have been reviewed before using a paid provider.
- [ ] Approval is still required for every outgoing email.
- [ ] Drafts and prospect-specific website claims have been checked.

Keep approval enabled while testing. Consider autopilot only if you explicitly
want Ale to send without individual approval and understand the safeguards in
[Approval and sending](docs/approval-and-sending.md).
