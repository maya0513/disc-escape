import type { LayoutProps } from "@kamski-js/frontend";
import "../styles/style.css";

export default function Layout(props: LayoutProps) {
  return <div class="app">{props.children}</div>;
}
