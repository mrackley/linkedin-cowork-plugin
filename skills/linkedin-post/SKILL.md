---
name: linkedin-post
description: |
  Creates and publishes LinkedIn posts on behalf of the user.
  Use when the user asks to "post to LinkedIn", "share on LinkedIn",
  "write a LinkedIn post", "publish to LinkedIn", "draft a LinkedIn update",
  "announce something on LinkedIn", "share my update on LinkedIn",
  or "post this to my LinkedIn profile".
  Also activates for requests like "tell my network about X" or
  "write something professional to share on LinkedIn".
license: MIT
metadata:
  author: Your Organization
  version: "1.0"
cowork.category: Social Media
cowork.icon: ShareAndroid
---

# LinkedIn Post

## What This Skill Does

Composes and publishes professional LinkedIn posts for the user. It retrieves
the user's LinkedIn profile, drafts content appropriate for a professional
audience, confirms with the user before posting, then publishes via the
LinkedIn connector.

## Workflow

1. **Understand the user's intent**
   - Ask what they want to share if the topic isn't clear
   - Identify any attached files, URLs, or key points to include
   - Determine the desired tone: thought leadership, announcement, personal insight, promotion

2. **Retrieve the user's LinkedIn profile**
   - Use the `get_linkedin_profile` tool to get the user's `personUrn`
   - This URN is required as the `author` field when posting

3. **Draft the post**
   - Write in first-person, professional tone
   - Keep it between 150–300 words for optimal engagement (longer posts supported up to 3,000 chars)
   - Use line breaks between paragraphs for readability
   - Include 3–5 relevant hashtags at the end
   - If the user provided specific text, use it as-is or lightly polish it—don't rewrite it completely
   - Do NOT use emojis unless the user explicitly asks

4. **Confirm with the user**
   - Show the full draft and ask for approval
   - Offer to adjust tone, length, or add/remove hashtags
   - Present visibility options: PUBLIC (default) or CONNECTIONS

5. **Publish**
   - Once the user approves, call `create_linkedin_post` with:
     - `person_urn`: from step 2
     - `text`: the approved post content
     - `visibility`: PUBLIC or CONNECTIONS (default: PUBLIC)
   - Report the result back to the user with a confirmation message

## Output Format

After posting, confirm success with:

> ✅ **Posted to LinkedIn successfully.**
> Here's a preview of what was published:
> ---
> [post content]
> ---
> [Direct link if available]

## Connector Tools

- `get_linkedin_profile` — Retrieves the authenticated user's LinkedIn profile and personUrn
- `create_linkedin_post` — Publishes a text post to LinkedIn

## Notes

- Images and videos are not supported in this version (text posts only)
- The user must have authorized the LinkedIn connector before this skill can run
- If the connector isn't connected, prompt the user to connect it from Sources & Skills
- Always confirm content with the user before publishing — never post without approval
