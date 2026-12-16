import {marked,type Token} from "./vendor/marked/marked";
import {createElement,Fragment,type ReactNode} from "react";

function render(tokens:Token[]):ReactNode {
  return tokens.map((t,i)=>{
    const inner=()=>"tokens" in t && t.tokens?render(t.tokens):"text" in t?t.text:t.raw;
    switch(t.type){
      case "heading":return createElement("h"+t.depth,{key:i},inner());
      case "blockquote":return <blockquote key={i}>{inner()}</blockquote>;
      case "paragraph":return <p key={i}>{inner()}</p>;
      case "list":return createElement(t.ordered?"ol":"ul",{key:i},t.items.map((item:{tokens:Token[]},j:number)=><li key={j}>{render(item.tokens)}</li>));
      case "table":return <table key={i}><tbody>{[t.header,...t.rows].map((row,j)=><tr key={j}>{row.map((cell:{tokens:Token[]},k:number)=><td key={k}>{render(cell.tokens)}</td>)}</tr>)}</tbody></table>;
      case "code":return <pre key={i}><code>{t.text}</code></pre>;
      case "codespan":return <code key={i}>{t.text}</code>;
      case "strong":return <strong key={i}>{inner()}</strong>;
      case "em":return <em key={i}>{inner()}</em>;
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


