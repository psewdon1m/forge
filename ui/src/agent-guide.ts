import type { DocArticle, DocChapter } from './documentation-types';

export const agentArticles: DocArticle[] = [
  {
    id: 'agent-bridge', title: 'Permissions', summary: 'Manage the access each client has to this Forge profile.',
    keywords: 'Codex Antigravity Local Qwen MCP agent grant revoke permission allow access',
    sections: [
      { title: 'Project access', paragraphs: [
        'Call get_project from the client you want to connect. Check the client name and the open project in Forge. Allow access lets that client read project content, edit canvases, create starter documents and change preferences across all projects you open in this profile. Deny leaves the client disconnected.',
        'Forge remembers the grant across project switches, updates and restarts. Codex, Antigravity and Local each have separate grants. The Local identity is shared by Agent chats that use the local model in this profile. A different profile or a new client identity requires approval.',
      ] },
      { title: 'Workflow approval', terms: [
        ['Deny', 'Cancel the requested run. The client keeps its project access.'],
        ['Allow once', 'Run the displayed workflow once. Forge asks again for the next run.'],
        ['Allow for profile', 'Allow this client to run future workflows, including other Python scripts and exports outside the project. Check the script and destination before granting this permission.'],
      ] },
      { title: 'Link Inspection', paragraphs: [
        'Agents can check an address locally and read the sanitized report. Project access and workflow permission leave page visits, Mozilla catalog requests and GitHub reads under your control in Link Inspection.',
      ] },
      { title: 'Withdraw access', paragraphs: [
        'Open File → Agents or Settings → Workspace → Manage agents. Reset workflow permission cancels the current workflow and keeps project access. Cancel workflow stops a one-time run. Revoke access removes both permissions for one client. Disconnect agents removes them for all three clients. Account sign-in and individual chat tool choices are managed separately.',
        'Revocation stops running agent scripts and cancels pending requests. Completed changes remain in the project. To undo a committed graph edit, return to the canvas and press Ctrl+Z.',
      ] },
    ],
    related: ['agent-connect', 'agent-ai', 'agent-workflows', 'diagnostic-logs'],
  },
  {
    id: 'agent-connect', title: 'Connect', summary: 'Register the local Forge MCP server once for each client.',
    keywords: 'Codex Antigravity Node.js MCP install configuration server profile',
    sections: [
      { title: 'Before you start', paragraphs: [
        'Install Node.js and start Forge Desktop. Open File → Agents → Connect to copy the command or configuration for this profile. Keep Forge open while the client works.',
        'Forge refreshes MCP/forge-mcp.mjs at startup. The same configuration works after an update or restart as long as you use the same profile.',
      ] },
      { title: 'Local in an Agent chat', steps: [
        'Use AI settings to check the Local engine. In an Agent chat select Local, choose a model and enable Forge MCP.',
        'Ask the model to read the active project. The first get_project call opens a Local access request. The built-in client uses the profile launcher automatically.',
      ] },
      { title: 'Codex', steps: [
        'Copy the Codex command in Agents and run it in PowerShell on the same computer. It registers a server named forge.',
        'Check the entry with codex mcp list. Refresh the client tools or start a new chat. Ask Codex to call get_project and report the active project and canvas.',
      ] },
      { title: 'Antigravity', steps: [
        'Open MCP Servers in Antigravity and edit the MCP configuration. Copy the forge entry from Agents into mcpServers. Keep the entries for your other servers.',
        'Save the configuration and refresh the tools or start a new chat. Ask Antigravity to call get_project and approve the request in Forge.',
      ] },
    ],
    related: ['agent-bridge', 'agent-start', 'agent-troubleshooting'],
  },
  {
    id: 'agent-start', title: 'First task', summary: 'Check the active project, preview an edit and verify the result.',
    sections: [
      { title: 'Start in Forge', steps: [
        'Open the project you want to edit. Select Space or open the Schematic or Pipeline where the agent should work. From File → Agents, click the project name or hold Left Alt and scroll down to return to that workspace. From Home the agent can list recent projects, open an existing folder or create a project in a parent folder you specify.',
        'Ask the client to call get_project. Check the project name and canvas before giving the agent an editing task. If you switch tabs, ask it to read the project again.',
        'Ask for a plan first. The agent can call describe_nodes to discover available nodes and ports, then validate_graph to check the proposed changes.',
        'Review the preview while apply_graph runs. Press Stop or Esc before the commit to cancel it. After the edit, check the result on the canvas or ask the agent to read the graph again.',
      ] },
      { title: 'Example request', paragraphs: [
        'Read the active Schematic. Plan a diagram with three nodes named Capture, Review and Export. Show the proposed connections before applying the edit. After saving, check that the three nodes and two links are present.',
      ] },
    ],
    related: ['agent-canvases', 'agent-tools'],
  },
  {
    id: 'agent-canvases', title: 'Canvases and files', summary: 'Build graphs, edit files and reuse groups across projects.',
    sections: [
      { title: 'Work on the right canvas', terms: [
        ['Space', 'Import files, place nodes, connect ports, resize cards, move selections and group objects. Check the input that a new link would replace.'],
        ['Schematic', 'Open the node with open_canvas. Use copy_selection to transfer supported notes, files, checklists and arrows between Space and Schematic in the same project. Export the diagram as PDF or JSON.'],
        ['Pipeline', 'Connect a file to Image on Space. Open Pipeline and connect Import to processing nodes and Viewer or Export. For RAW, add RAW Develop and set Export delivery to sdrPng. Check the result with preview_image.'],
        ['Framework', 'Read frames and jobs with inspect_node. Configure them on Space. Import images using the Framework node ID and use auto_mask on an imported version. Select Screen for a smaller presentation PDF.'],
      ] },
      { title: 'Place nodes and groups', paragraphs: [
        'Use get_project to read the active canvas and its current positions. Give the agent coordinates in that canvas. For example, ask it to place a new node 40 units to the right of an existing card. Use space_action with moveSelection and placements to move existing Space nodes.',
        'To place a node by hand, press Tab or double-click empty canvas. Drag an entry to preview its size at the current zoom. The drop point sets the top-left corner. To move an existing node, drag from any point on it. The agent uses coordinates directly. The tilt and landing animation are visual feedback for manual drops.',
      ] },
      { title: 'Files and templates', paragraphs: [
        'Follow the project’s AGENTS.md and check .history/00-READ-FIRST.txt. If the owner requests starter files, use project_setup on a Project Setup card in a saved project. Create only the requested files. Existing files block creation.',
        'Keep one .history/YYYY-MM-DD-short-goal.md journal per substantial goal. Append complete entries across related tasks and chats. Record the UTC time, agent and chat ID, requester, goal, work and verification. Coordinate with other writers and exclude secrets.',
        'Use import_files with up to 50 absolute paths. Review the file list in Forge. To edit a file, connect it to Editor and use editor_action. Use page-relative coordinates for PDF marks and supply both the original and replacement text for DOCX.',
        'Save a Space group with save_template. For Pipeline, use canvas_action with save_template. Use list_templates to find the saved ID. On Space, use space_action with insertTemplate, templateId and position. In Pipeline, use canvas_action with insert_template, nodeId and x/y. The coordinates locate the top-left of the group. Reconnect external ports after insertion. File → Templates shows required components and lets you remove saved templates.',
      ] },
    ],
    related: ['group-templates', 'pipeline-graph', 'scheme-canvas'],
  },
  {
    id: 'agent-workflows', title: 'Workflows and analysis', summary: 'Run a signal chain, inspect results and trace activity.',
    sections: [
      { title: 'Run Python', steps: [
        'Import the .py file, connect it to Editor and connect Editor Files to Terminal. Use edit_python to save changes. Connect a Signal Button to the Terminal trigger.',
        'Request run_workflow on the Signal Button. Check the script and working directory in the approval dialog. The output signal fires only on success.',
        'Use stop_terminal from the same MCP session to stop the script. Check the exit code, output and failed steps before running again.',
      ] },
      { title: 'Inspect and export', paragraphs: [
        'Use analyze_node on connected image and audio monitors. For Comparison, obtain the link ID, source revision and version ID for each of two different items from inspect_node. For Metadata Inspection, start with a basic report before requesting deep, forensic or intelligence analysis.',
        'Use components to check and install optional models. Confirm installations, removals and proxy changes in Forge.',
        'For Web or Cinema, open the node with open_canvas before using site_action. Green address text allows loading. Review yellow warnings in Forge before approving. Red blocks loading.',
        'Use run_pipeline_batch for Pipeline outputs, run_workflow for Framework jobs and export_node for Dataset files. Check the destination before approving writes outside the project.',
      ] },
      { title: 'Inspect links', steps: [
        'Call check_link with an address. Add expectedHost or expectedObject to compare the exact domain or a GitHub owner/repository. Read the rule codes, confidence and coverage.',
        'Use analyze_node with operation local on a Link Inspection node. Check the connected links or supply one address on an empty node. This temporary result leaves the saved report intact.',
        'Use inspect_node to read the saved report. Match a finding’s event numbers to Network using the same runId. Connect Report to Dataset Data for the available worksheets.',
        'For a network visit, open Link Inspection in Forge and approve the specific operation. The page, Mozilla catalog and GitHub repository each require separate approval. Read QR locally uses the current capture.',
      ] },
      { title: 'Follow a run', paragraphs: [
        'Open Logs → Agents to review decisions and workflow steps. Use the title-bar filter to switch to Templates for insertions or Link Inspection for checks and approvals. Use the reference from Logs or .history to follow an operation. The final field in .history identifies Agent (Codex), Agent (Antigravity), Agent (Local), User or User (scheduled).',
      ] },
    ],
    related: ['agent-bridge', 'signal-chain', 'diagnostic-logs'],
  },
  {
    id: 'agent-ai', title: 'AI Workspace', summary: 'Build a research graph, check a revision and choose what an Agent chat can do.',
    keywords: 'Development RAG Research study Local Qwen projectSettings configure_ai inspect_node permissions',
    sections: [
      { title: 'Choose the level of access', terms: [
        ['Settings → AI', 'Check Local, Codex or Antigravity for this profile. Sign in once using the client. Check refreshes the available models.'],
        ['File → Agents', 'Grant or revoke project access for each MCP client. Workflow runs have a separate permission. Model counts reflect the last check.'],
        ['Agent → tools', 'Enable files, web, commands and Forge MCP for this chat. Start with View. Confirm reviews changes. Trusted ends when you close the project.'],
        ['Research', 'Use Local or Evidence Only to work within one RAG. Research has no project tools, web or MCP access.'],
      ] },
      { title: 'Build and inspect a graph', steps: [
        'Read get_project, then describe_nodes. Link sources to development, its data output to rag and the context output to study for Research or agent for Agent. Use projectSettings for the single resource card.',
        'Use validate_graph, check the preview, then apply_graph. Re-read get_project to get current node IDs and the Space revision.',
        'Call inspect_node with projectId, revision and nodeId. readyRevision belongs to the collection. A null value means there is no published revision. Check sources, gaps, busy and pending before relying on the result. Chat text and source bodies are excluded.',
        'Use configure_ai for one setting at a time. For example, request mode Snapshot on Development. Review the card ID and value in Forge. A new revision waits for an incoming Signal. Recheck the result with inspect_node.',
      ] },
      { title: 'What an agent can change', paragraphs: [
        'Development accepts mode, depth and paused. RAG accepts semantic and paused. Project Settings accepts profile and paused. Use true or false for switches. Forge checks the project and current settings again after approval.',
        'Source sharing, access to folders, model sign-in and chat rights remain under manual control. A workflow grant does not approve an AI setting. View allows inspection only.',
        'Logs → Agents shows client decisions. Logs → AI Workspace includes connection checks and project operations. Match the Reference in Event details with the bracketed ID in a project .history entry.',
      ] },
    ],
    related: ['settings-ai', 'node-development', 'node-rag', 'node-study', 'node-agent', 'node-project-settings', 'diagnostic-logs'],
  },
  {
    id: 'agent-tools', title: 'MCP tools', summary: 'Find the tool for each task. Use the current project ID and revision for edits.',
    keywords: 'MCP tools reference commands API',
    sections: [
      { title: 'Projects and canvases', terms: [
        ['get_project', 'Read the active project, revision, canvas and graph. Call this first to request access.'],
        ['list_projects', 'List recent projects and open tabs.'],
        ['create_project / open_project', 'Create a project in a parent folder or open a local project from Home.'],
        ['activate_project / close_project', 'Switch to a project, open it in the background or close the current project.'],
        ['save_project / project_history', 'Save pending edits or read available revisions. The journal lives in .history.'],
        ['project_setup', 'On Space, use the Project Setup node ID and current revision. Choose history for the journal guide, readme for README.md or agents for AGENTS.md. Create SSH keys on the card in Forge.'],
        ['archive_project / restore_project / merge_project', 'Create a full archive including .ssh and private keys. Confirm inclusion of research data in Forge when prompted. Restore a project or Documentation revision, or merge a project folder.'],
        ['open_canvas / fit_all', 'Switch workspaces by node ID or fit the Space canvas.'],
        ['describe_nodes / inspect_node', 'Read supported kinds and ports, or inspect a node and its inputs, settings and outputs.'],
      ] },
      { title: 'Graph edits', terms: [
        ['validate_graph / apply_graph / cancel_graph', 'Check an edit, apply its plan ID or cancel it before commit. Plans belong to the requesting session.'],
        ['configure_ai', 'Request one reviewed change on Development, RAG or Project Settings. Use inspect_node to check the result.'],
        ['space_action', 'Edit Space objects, groups, settings and links. Undo, redo or restore a revision.'],
        ['canvas_action', 'Edit Schematic or Pipeline groups and links. Save and insert Pipeline templates. Use inspect_node on the open canvas to get the document for replace.'],
        ['copy_selection / draw_arrow', 'Duplicate or transfer supported objects. Draw straight or Bézier arrows on Space.'],
        ['add_reference', 'Insert a Reference Monitor with the built-in chart.'],
        ['list_templates / save_template / remove_template', 'Read libraries, save a Space group or remove a template.'],
      ] },
      { title: 'Content and tools', terms: [
        ['import_files / preview_image', 'Import local files or read an image preview from Space or a Pipeline Viewer.'],
        ['read_text / edit_text', 'Read text and supported documents, or edit a project text file.'],
        ['editor_action / edit_python', 'Edit connected media, documents, tables, text or Python source.'],
        ['directory_action', 'Manage Directory entries.'],
        ['export_node', 'Export Schematic as PDF or JSON, or Dataset as CSV, TSV or XLSX.'],
        ['check_link / site_action', 'Check an address offline with expectedHost and expectedObject, or control Web, Sources and Cinema.'],
        ['analyze_node', 'Run monitors, Comparison, Palette, Metadata Inspection or Framework masking. For Link Inspection use local. Read saved results with inspect_node.'],
        ['run_workflow / stop_terminal / run_pipeline_batch', 'Run a workflow, stop your session’s script or publish Pipeline Batch files.'],
        ['components', 'Check availability, install, cancel or remove a downloadable component.'],
        ['get_settings / set_settings / agent_logs', 'Read preferences, update them using their revision or review recent agent activity. Pass includeAI to get_settings for the last model counts. Use component ai, research or setup with agent_logs for focused diagnostics.'],
      ] },
    ],
    related: ['agent-start', 'agent-workflows'],
  },
  {
    id: 'agent-troubleshooting', title: 'Troubleshooting', summary: 'Resolve connection, permission and revision errors.',
    sections: [
      { title: 'Connection', terms: [
        ['No forge tools', 'Check that Node.js is available to the client. Verify the profile path in Agents → Connect. Refresh the tools or start a new chat.'],
        ['Forge unavailable', 'Open Forge Desktop and bring its window to the foreground. Wait until the project loads, then call get_project.'],
        ['Access declined', 'Check the client name and permissions. Call get_project to request access again. A workflow approval is separate from project access.'],
      ] },
      { title: 'Editing and execution', terms: [
        ['Project changed', 'Read get_project again. Check the active tab, canvas and revision. Validate a new plan using the current IDs.'],
        ['Missing input', 'Use describe_nodes to check port types and inspect_node to read the inputs. Reconnect missing files or external template ports.'],
        ['consent_required', 'A Link Inspection network request needs confirmation in Forge. Use local for an offline result or inspect_node for the saved report.'],
        ['Missing model', 'Open Settings → Components. Check the required model and wait for installation to finish before retrying.'],
        ['Failed run', 'Review the step, output and exit code in Logs. Check the script, destination and connected signal before rerunning.'],
      ] },
    ],
    related: ['agent-connect', 'agent-bridge', 'diagnostic-logs'],
  },
];

export const agentChapter: DocChapter = {
  id: 'agents', title: 'Agents', group: 'Guide', summary: 'Connect Codex, Antigravity or Local to Forge and control what each client can do.',
  articles: agentArticles,
};
