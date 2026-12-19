import {marked,type Token} from "./vendor/marked/marked";
import {createElement,Fragment,type ReactNode} from "react";

/**
 * 渲染列表项。参考 Obsidian 的两个行为：
 * 1. 待办（- [ ] / - [x]）渲染成真正的方框，而不是把 "[ ]" 当正文显示；
 * 2. 勾选过的待办正文加删除线、变淡，一眼能区分已完成。
 */
function renderListItem(item:Token & {task?:boolean;checked?:boolean},key:number):ReactNode {
  const kids = (item as {tokens?:Token[]}).tokens ?? [];
  if(item.task){
    const done = !!item.checked;
    return (
      <li key={key} className={"md-task"+(done?" is-done":"")}>
        <span className="md-box" aria-hidden="true">{done?"✓":""}</span>
        <span className="md-task-text">{render(kids)}</span>
      </li>
    );
  }
  return <li key={key}>{render(kids)}</li>;
}

function render(tokens:Token[]):ReactNode {
  return tokens.map((t,i)=>{
    const inner=()=>"tokens" in t && t.tokens?render(t.tokens):"text" in t?t.text:t.raw;
    switch(t.type){
      case "heading":return createElement("h"+t.depth,{key:i},inner());
      case "blockquote":return <blockquote key={i}>{inner()}</blockquote>;
      case "paragraph":return <p key={i}>{inner()}</p>;
      case "list":return createElement(t.ordered?"ol":"ul",{key:i,className:"md-list"},
        (t.items??[]).map((item:Token,j:number)=>renderListItem(item as Token & {task?:boolean;checked?:boolean},j)));
      case "table":return <table key={i}><tbody>{[t.header,...t.rows].map((row,j)=><tr key={j}>{row.map((cell:{tokens:Token[]},k:number)=><td key={k}>{render(cell.tokens)}</td>)}</tr>)}</tbody></table>;
      case "code":return <pre key={i}><code>{t.text}</code></pre>;
      case "codespan":return <code key={i}>{t.text}</code>;
      case "strong":return <strong key={i}>{inner()}</strong>;
      case "em":return <em key={i}>{inner()}</em>;
      case "del":return <del key={i}>{inner()}</del>;
      case "hr":return <hr key={i}/>;
      case "br":return <br key={i}/>;
      case "link":return <span key={i} title={t.href}>{inner()}{t.href!==t.text?" ("+t.href+")":""}</span>;
      case "text":return <Fragment key={i}>{inner()}</Fragment>;
      case "space":return null;
      default:return t.raw;
    }
  });
}
export function Markdown({body}:{body:string}){
  try{return <div className="md-view">{render(marked.lexer(body,{gfm:true,breaks:true}))}</div>}
  catch{return <pre>{body}</pre>}
}
