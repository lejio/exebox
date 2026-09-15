import type { BaseLayoutProps } from 'fumadocs-ui/layouts/shared';
import Image from 'next/image';
import { appName, gitConfig } from './shared';

export function baseOptions(): BaseLayoutProps {
  return {
    nav: {
      title: (
        <>
          <Image
            src="/exebox_black.svg"
            alt=""
            width={22}
            height={22}
            className="dark:hidden"
            unoptimized
          />
          <Image
            src="/exebox_white.svg"
            alt=""
            width={22}
            height={22}
            className="hidden dark:inline"
            unoptimized
          />
          <span>{appName}</span>
        </>
      ),
    },
    githubUrl: `https://github.com/${gitConfig.user}/${gitConfig.repo}`,
  };
}
