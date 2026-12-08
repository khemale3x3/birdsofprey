# Social outreach through your agent

Ale does not log in to social networks or send social messages. Its MCP server
can provide a read-only `social_context(prospect_id)` brief with the selected
prospect's name, title and LinkedIn profile URL; the company's website facts
and signals; and your product, tone and offer context. It deliberately omits
the prospect's email address and phone number.

Connect both Ale's MCP server and the social MCP tools you choose to the same
AI agent. The agent can use `social_context` to prepare a relevant message,
then use its separately configured social tool to send it. Ale's email Outbox,
approval settings, daily email limits and activity log do not control or record
actions performed by another MCP server. The external tool and agent determine
what can be sent and whether they ask you first. Give the agent autonomous-send
permission only in that agent's own settings if that is what you want.

The brief includes only the LinkedIn URL Ale currently stores for a contact.
For Instagram, X or other profiles, the agent needs its own permitted way to
identify the right account; it should not assume that a same-name account is
the prospect. Follow the social network's current rules and the connected
tool's requirements.

To connect Ale, use `ale mcp install` for supported clients or `ale mcp --print`
to see the stdio configuration for another MCP client. The user must start the
dashboard first (`ale dashboard`).
