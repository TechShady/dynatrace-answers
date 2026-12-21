"use strict";

(function () {
  const markdown = window.markdownit({ html: false, linkify: false });
  markdown.validateLink = (url) => {
    try {
      const target = new URL(url);
      return target.protocol === "https:" && !target.username && !target.password;
    } catch {
      return false;
    }
  };
  markdown.renderer.rules.link_open = (tokens, index, options, env, renderer) => {
    tokens[index].attrSet("target", "_blank");
    tokens[index].attrSet("rel", "noopener noreferrer");
    return renderer.renderToken(tokens, index, options);
  };
  markdown.renderer.rules.image = (tokens, index) => markdown.utils.escapeHtml(tokens[index].content);
  markdown.renderer.rules.table_open = () => '<div class="analysis-table-wrap"><table>';
  markdown.renderer.rules.table_close = () => "</table></div>";

  window.renderMarkdown = (value) => markdown.render(String(value || ""));
})();
