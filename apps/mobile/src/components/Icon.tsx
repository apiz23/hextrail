import Svg, { Circle, Line, Path, Rect } from 'react-native-svg';
import { COLORS } from '../theme.js';
import { ICONS, type IconName, type IconNode } from './icon-data.js';

export type { IconName } from './icon-data.js';

function renderNode(node: IconNode, index: number) {
  switch (node[0]) {
    case 'path':
      return <Path key={index} {...node[1]} />;
    case 'circle':
      return <Circle key={index} {...node[1]} />;
    case 'rect':
      return <Rect key={index} {...node[1]} />;
    case 'line':
      return <Line key={index} {...node[1]} />;
  }
}

/** Decorative icon: the control around it always carries the accessible name. */
export function Icon({
  name,
  size = 18,
  color = COLORS.foreground,
}: {
  name: IconName;
  size?: number;
  color?: string;
}) {
  const nodes: readonly IconNode[] = ICONS[name];
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      accessible={false}
      importantForAccessibility="no-hide-descendants"
    >
      {nodes.map(renderNode)}
    </Svg>
  );
}
