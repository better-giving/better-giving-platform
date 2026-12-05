import { Tab, TabList, TabPanel, Tabs } from "@better-giving/ui";
import { CodeIcon, TableIcon } from "lucide-react";

export const Default = () => (
  <Tabs classes="w-96" defaultValue="donation">
    <TabList aria-label="Settings">
      <Tab value="donation">Donation</Tab>
      <Tab value="campaigns">Supporter campaigns</Tab>
      <Tab value="donation-form">Donation form</Tab>
    </TabList>
    <TabPanel value="donation" classes="text-sm">
      Receipt message and donor address settings
    </TabPanel>
    <TabPanel value="campaigns" classes="text-sm">
      Let supporters run campaigns for this nonprofit
    </TabPanel>
    <TabPanel value="donation-form" classes="text-sm">
      Payment methods, suggested amounts and goal
    </TabPanel>
  </Tabs>
);

export const SmallWithIcons = () => (
  <Tabs classes="w-96" defaultValue="table">
    <TabList aria-label="Records view" size="sm">
      <Tab value="table" classes="gap-1">
        <TableIcon aria-hidden className="icon-sm" />
        Records
      </Tab>
      <Tab value="json" classes="gap-1">
        <CodeIcon aria-hidden className="icon-sm" />
        JSON
      </Tab>
    </TabList>
    <TabPanel value="table" classes="text-sm">
      Distribution $1,240.00
    </TabPanel>
    <TabPanel value="json" classes="text-xs">
      {'{ "_record": "distribution", "net": 1240 }'}
    </TabPanel>
  </Tabs>
);

export const Stretch = () => (
  <Tabs classes="w-96" defaultValue="1">
    <TabList aria-label="Projection period" stretch>
      <Tab value="1">1 Year</Tab>
      <Tab value="5">5 Year</Tab>
      <Tab value="10">10 Year</Tab>
    </TabList>
    <TabPanel value="1" classes="text-sm">
      Year 1 balance $52,000
    </TabPanel>
    <TabPanel value="5" classes="text-sm">
      Year 5 balance $281,000
    </TabPanel>
    <TabPanel value="10" classes="text-sm">
      Year 10 balance $624,000
    </TabPanel>
  </Tabs>
);

export const Scroll = () => (
  <Tabs classes="w-80" defaultValue="profile">
    <TabList aria-label="Sections" scroll>
      <Tab value="profile">Better Giving page</Tab>
      <Tab value="campaigns">Campaigns</Tab>
      <Tab value="programs">Programs</Tab>
      <Tab value="media">Media</Tab>
      <Tab value="donate">Donate</Tab>
    </TabList>
    <TabPanel value="profile" classes="text-sm">
      About the organization
    </TabPanel>
  </Tabs>
);
