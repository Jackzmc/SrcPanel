<template>
  <div class="grid grid-cols-3 gap-2">
    <div class="col-span-2 space-y-2">
      <UCard>
        <h3 class="text-lg font-semibold">
          Player Statistics
        </h3>
        <PlayerStats :steamid="props.steamid" />
      </UCard>
      <UCard>
        <h3 class="text-lg font-semibold">
          Logs
        </h3>
        <UBadge class="text-warning">
          Available in future updates
        </UBadge>
      </UCard>
    </div>
    <div class="space-y-2">
      <UCard class="bg-light-blue">
        <h3 class="text-lg font-semibold">
          Reputation
        </h3>
        <div>Neutral (-0.13)</div>
      </UCard>
      <UCard v-if="data.profile" class="bg-light-blue">
        <h2 class="text-xl font-bold mb-2">
          Profile
        </h2>
        <div class="px-2">
          <h3 class="text-lg font-semibold">
            Birth Day
          </h3>
          <div>{{ birthDate }}</div>
        </div>
      </UCard>
      <UCard v-else>
        <h2 class="text-xl font-semibold">
          Profile
        </h2>
        <div>No profile data available</div>
      </UCard>
      <div class="flex auto-cols-max grid-flow-col gap-2">
        <UButton variant="outline" color="neutral" target="_blank" :to="urls.stats" trailing-icon="lucide:square-arrow-out-up-right">
          Stats Profile
        </UButton>
        <UButton variant="outline" color="neutral" target="_blank" :to="urls.steam" trailing-icon="lucide:square-arrow-out-up-right">
          Steam Profile
        </UButton>
        <UButton variant="outline" color="neutral" target="_blank" :to="urls.logs" trailing-icon="lucide:square-arrow-out-up-right">
          View in Logs
        </UButton>
      </div>
      <div class="flex flex-cols gap-2 flex-wrap">
        <UTooltip text="Request for steam information (name) to be updated">
          <UButton class="w-full" variant="outline" color="neutral" leading-icon="lucide:rotate-cw" @click="updateInfo">
            Update Steam Info
          </UButton>
        </UTooltip>
        <UTooltip text="Simulate logged in experience of user">
          <UButton class="w-full impersonate" variant="outline" color="neutral" leading-icon="lucide:circle-user" @click="impersonate">
            Impersonate
          </UButton>
        </UTooltip>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import type { APIUserDetails } from "@srcpanel/common/User";
import PlayerStats from "@/components/users/overview/PlayerStats.vue";
import SteamID from "steamid";

const toast = useToast()

const props = defineProps<{
  steamid: string;
  data: APIUserDetails;
}>();

definePageMeta({
  subtab: "profile"
})

const steamid = computed(() => new SteamID(props.steamid));

const urls = computed(() => {
  return {
    stats: `https://stats.jackz.me/users/${props.steamid}`,
    steam: `https://steamcommunity.com/profiles/${steamid.value.getSteamID64()}`,
    logs: `/admin/audit?client=${props.steamid}`,
  };
});

const birthDate = computed(() => {
  if (!props.data) return null;
  const profile = props.data.profile;
  if (!profile) return null;
  const date = new Date(2000, profile.birthMonth ?? 0, profile.birthDate);
  if (profile.birthMonth) {
    return date.toLocaleDateString("en-US", { month: "long", day: "numeric" });
  } else if (profile.birthDate) {
    return date.toLocaleDateString("en-US", { day: "numeric" });
  }
  return null;
});

async function updateInfo() {
  const response = await request(`/api/users/${props.steamid}/update`, { method: "POST" })
  if('error' in response) {
    toast.add({
      color: "error",
      title: `Failed to enqueue update`,
      description: response.error.message
    })
  } else {
    toast.add({
      color: "success",
      title: `User has been added to the update queue`,
    })
  }
}

async function impersonate() {
  const response = await request(`/api/admins/impersonate/${props.steamid}`, { method: "POST" })
  if('error' in response) {
    toast.add({
      color: "error",
      title: `Failed to impersonate`,
      description: response.error.message
    })
  } else {
    toast.add({
      color: "success",
      title: `You are now impersonating ${props.steamid}`,
    })
    window.location.reload()
  }
  
}

</script>
